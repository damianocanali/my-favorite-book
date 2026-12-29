import { checkRateLimit, handleCors, withCors } from './_rateLimit.js'
import { logUsage, estimateAnthropicCostCents } from './_usage.js'
import { requireUser, validatePrompt, validateSourceImage, moderatePrompt, moderateImage, imageFlagged, enforceDailyCap, IMAGE_MODERATION_TIMEOUT_MS } from './_aiGuard.js'
import { classifyAttestation, dailyCapFor, hourlyLimitFor } from './_appAttest.js'
import { storeIllustration } from './_imageStore.js'
import { isStudent, rejectStudent, enforceStudentImageCap, refundStudentImage } from './_school.js'
import { validateScenePayload, rawTextForModeration, moderationChunks, writeScene, buildFluxPrompt, SCENE_MODEL } from '../lib/imageScene.js'
import { safeDetail } from './_logSafe.js'
import { drawPicture, imageKeyConfigured, IMAGE_SERVICE } from './_imageModel.js'

export const config = { runtime: 'edge' }

const IMAGE_GEN_LIMIT = 20 // requests per hour per IP
// The whole request stays under ~23 s (Vercel edge functions must start
// responding within 25 s). The picture model gets whatever is left, but at least 5 s.
const REQUEST_DEADLINE_MS = 23_000
const MIN_DRAW_MS = 5_000
// The finished picture is screened before it is stored (review §7 item 11).
// That check runs AFTER the drawing, so its time is held back from the model's
// share of the deadline; it gets whatever is left, at least 1 s, at most
// IMAGE_MODERATION_TIMEOUT_MS.
const IMAGE_MODERATION_RESERVE_MS = 3_000
// The check always gets at least the reserve, even if the drawing ran long.
const MIN_IMAGE_MODERATION_MS = IMAGE_MODERATION_RESERVE_MS

export default async function handler(req) {
  const corsResponse = handleCors(req)
  if (corsResponse) return corsResponse

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  const startedAt = Date.now()
  const auth = await requireUser(req)
  if (!auth.ok) return auth.response

  // Read the raw body ONCE — the App Attest assertion signs these exact
  // bytes, so the same buffer must be hashed and then parsed.
  let rawBody, payload
  try {
    rawBody = new Uint8Array(await req.arrayBuffer())
    payload = JSON.parse(new TextDecoder().decode(rawBody))
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  // Attested iOS requests get the full caps; unattested (web, older
  // builds) get reduced ones. Invalid assertions 401 in enforce mode.
  const attest = await classifyAttestation(req, rawBody, auth.userId)
  if (attest.reject) return attest.reject

  const { allowed } = checkRateLimit(
    `generate-image:${auth.userId}`,
    hourlyLimitFor(attest.attested, IMAGE_GEN_LIMIT)
  )
  if (!allowed) {
    return new Response(
      JSON.stringify({ error: 'Too many requests. Please try again in an hour.', code: 'rate_limited' }),
      { status: 429, headers: withCors({ 'Content-Type': 'application/json' }, req) }
    )
  }

  if (!imageKeyConfigured()) {
    console.error('[generate-image] OPENAI_API_KEY is not set in this environment')
    return new Response(JSON.stringify({ error: 'API key not configured' }), {
      status: 500,
      headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  try {
    const { sourceImage } = payload

    // A class account never uploads a photo of a child to a model — no
    // consent chain for that image exists on this account type (same guard
    // as generate-avatar.js).
    if (isStudent(auth) && sourceImage) return rejectStudent(auth, req)

    // Two request shapes:
    //  - STRUCTURED ({ kind, pageText, characters, setting, ... }): current
    //    web + iOS. The server writes the English scene (lib/imageScene.js),
    //    so the child's prose never reaches the image model verbatim.
    //  - LEGACY ({ prompt }): older app builds that still send a finished
    //    prompt. Kept working unchanged.
    const structured = payload?.kind != null
    let input = null
    if (structured) {
      const v = validateScenePayload(payload)
      if (!v.ok) {
        return new Response(JSON.stringify({ error: v.error }), {
          status: v.status, headers: withCors({ 'Content-Type': 'application/json' }, req),
        })
      }
      input = v.input
      if (input.kind === 'edit' && !sourceImage) {
        return new Response(JSON.stringify({ error: 'Missing sourceImage' }), {
          status: 400, headers: withCors({ 'Content-Type': 'application/json' }, req),
        })
      }
    } else {
      const promptErr = validatePrompt(payload?.prompt, req)
      if (promptErr) return promptErr
    }
    // Edits may point at the caller's own saved picture in our bucket.
    const imageErr = validateSourceImage(sourceImage, req, { storedFor: auth.userId })
    if (imageErr) return imageErr

    // Moderate the child's RAW text before anything paid sees it.
    // Chunked (overlapping) so the whole text is read — moderatePrompt
    // truncates at 8000 — and in parallel so a long page isn't slower.
    // Students fail CLOSED when moderation can't run (review §7 item 10).
    const modOpts = { failClosed: isStudent(auth) }
    const rawText = structured ? rawTextForModeration(input) : payload.prompt
    const modErrs = await Promise.all(moderationChunks(rawText).map((chunk) => moderatePrompt(chunk, req, modOpts)))
    const modErr = modErrs.find(Boolean)
    if (modErr) return modErr

    // Students draw from their class's shared allowance, not the consumer
    // daily cap (owner decision D5) — checked before any paid model call,
    // including the scene writer. One image = one cap tick; the scene call
    // is part of that image, never counted separately.
    const capErr = isStudent(auth)
      ? await enforceStudentImageCap(auth, req)
      : await enforceDailyCap(auth.userId, req, dailyCapFor(attest.attested))
    if (capErr) return capErr

    let prompt = payload.prompt
    if (structured) {
      const written = await writeScene(input, { apiKey: process.env.ANTHROPIC_API_KEY })
      if (written.usage) {
        logUsage({
          service: 'anthropic',
          feature: 'image_scene',
          model: SCENE_MODEL,
          input_tokens: written.usage.input_tokens,
          output_tokens: written.usage.output_tokens,
          cost_cents: estimateAnthropicCostCents({ model: SCENE_MODEL, ...written.usage }),
        })
      }
      if (!written.scene) {
        // Only an edit gets here: its fallback would have to carry the
        // child's own words, so we refuse rather than send them to the image model.
        return new Response(
          JSON.stringify({ error: "We couldn't change the picture just now. Please try again in a moment.", code: 'scene_unavailable' }),
          { status: 503, headers: withCors({ 'Content-Type': 'application/json' }, req) }
        )
      }
      prompt = buildFluxPrompt(written.scene, input.kind)
      const finalErr = validatePrompt(prompt, req)
      if (finalErr) return finalErr
      // And the FINAL prompt, in case the rewrite produced something the
      // raw text didn't (legacy prompts ARE their raw text: moderated above).
      const modErr = await moderatePrompt(prompt, req, modOpts)
      if (modErr) return modErr
    }

    // The model, its size and its quality live in api/_imageModel.js.
    const isEdit = Boolean(sourceImage)

    // Generation takes a while, but a hung upstream must not hold the
    // function open until the platform kills it.
    const controller = new AbortController()
    const drawMs = Math.max(MIN_DRAW_MS, startedAt + REQUEST_DEADLINE_MS - IMAGE_MODERATION_RESERVE_MS - Date.now())
    const timer = setTimeout(() => controller.abort(), drawMs)
    let drawn
    try {
      drawn = await drawPicture({ prompt, shape: 'page', sourceImage, signal: controller.signal })
    } catch (e) {
      if (e?.name !== 'AbortError') throw e
      console.error('[generate-image] picture model timed out')
      if (isStudent(auth)) await refundStudentImage(auth.appMetadata?.student_id)
      return new Response(
        JSON.stringify({ error: 'Image generation took too long. Please try again.', code: 'timeout' }),
        { status: 504, headers: withCors({ 'Content-Type': 'application/json' }, req) }
      )
    } finally {
      clearTimeout(timer)
    }

    if (!drawn.ok) {
      console.error('[generate-image] picture model error', drawn.status, safeDetail(drawn.detail))
      // The model's own safety check said no: ask for different words.
      if (drawn.blocked) return imageFlagged(req)
      // The picture service is down, which is nobody's fault here: a student
      // gets the picture back. `scene_unavailable` is a code the released
      // apps already know, so they say "We couldn't do that just now"
      // instead of "Something went wrong", with no app update.
      if (isStudent(auth)) await refundStudentImage(auth.appMetadata?.student_id)
      return new Response(
        JSON.stringify({ error: 'Image generation failed. Please try again.', code: 'scene_unavailable' }),
        { status: 502, headers: withCors({ 'Content-Type': 'application/json' }, req) }
      )
    }

    const { b64 } = drawn
    if (!b64) {
      return new Response(JSON.stringify({ error: 'No image data returned' }), {
        status: 500,
        headers: withCors({ 'Content-Type': 'application/json' }, req),
      })
    }

    logUsage({
      service: IMAGE_SERVICE,
      feature: isEdit ? 'edit_image' : 'generate_image',
      model: drawn.model,
      images: 1,
      cost_cents: drawn.costCents,
    })

    // Screen the finished picture before it is stored or shown. Flagged →
    // never stored (400 image_flagged). Moderation down → students fail
    // closed, adults fail open (logged).
    const imageModMs = Math.min(
      IMAGE_MODERATION_TIMEOUT_MS,
      Math.max(MIN_IMAGE_MODERATION_MS, startedAt + REQUEST_DEADLINE_MS - Date.now())
    )
    const outputErr = await moderateImage(b64, req, { failClosed: isStudent(auth), timeoutMs: imageModMs })
    if (outputErr) {
      // Refused because moderation was DOWN (fail closed, students only):
      // the class allowance must not pay for a picture the child never got.
      // A flagged picture (400) stays charged — it was a real generation.
      if (outputErr.status === 503 && isStudent(auth)) await refundStudentImage(auth.appMetadata?.student_id)
      return outputErr
    }

    // Park the art in Storage and hand back a URL. Books sync with a URL
    // intact, so the print pipeline can actually fetch the image — a
    // base64 data URL got stripped to '[saved-locally]' on sync and
    // printed as a broken image. Falls back to the data URL if Storage is
    // unavailable, so a paid generation is never lost to a storage blip.
    const stored = await storeIllustration(b64, auth.userId, isEdit ? 'edit' : 'page')

    return new Response(JSON.stringify({ image: stored ?? `data:image/png;base64,${b64}` }), {
      status: 200,
      headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  } catch (err) {
    console.error('[generate-image] error', err?.message)
    return new Response(JSON.stringify({ error: 'Image generation failed.' }), {
      status: 500,
      headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }
}
