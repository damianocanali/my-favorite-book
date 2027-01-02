// Draws a picture with the image model. This is the ONE place that knows which
// company and model the app uses, so the next change is made here (or, for
// another OpenAI model or quality, with an environment variable and no code).
//
// Why OpenAI: Together stops hosting every picture model on 2027-01-04
// (docs.together.ai/docs/deprecations, checked 2026-12-26). OpenAI publishes
// rules for apps used by under-18s; Vercel AI Gateway and fal.ai do not allow
// a children's app. The app already uses OPENAI_API_KEY for moderation.
//
// Photos of children: OpenAI asks for zero data retention before it is sent
// personal data of under-13s, so the photo avatar is OFF unless PHOTO_AVATARS
// is 'on'. See photoAvatarsEnabled().
import { estimateOpenAIImageCostCents } from './_usage.js'

const GENERATIONS_URL = 'https://api.openai.com/v1/images/generations'
const EDITS_URL = 'https://api.openai.com/v1/images/edits'

export const IMAGE_SERVICE = 'openai'
export const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6-flare'
export const DEFAULT_IMAGE_QUALITY = 'low'

// Read at call time, not module load, so an env change needs no code change.
export const imageModel = () => process.env.IMAGE_MODEL || DEFAULT_IMAGE_MODEL
const imageQuality = () => process.env.IMAGE_QUALITY || DEFAULT_IMAGE_QUALITY

export const imageKeyConfigured = () => Boolean(process.env.OPENAI_API_KEY)
export const photoAvatarsEnabled = () => process.env.PHOTO_AVATARS === 'on'

const RETRY_WAIT_MS = 700

// Pages keep the 3:2 shape of the old 768x512 pictures; avatars stay square.
const SIZES = { page: '1536x1024', avatar: '1024x1024' }

/**
 * @param {object} o
 * @param {string} o.prompt
 * @param {'page'|'avatar'} [o.shape]
 * @param {string} [o.sourceImage]  data: URI or our own https URL → an edit
 * @param {AbortSignal} [o.signal]
 * @returns {Promise<{ok: true, b64: string|undefined, model: string, costCents: number}
 *   | {ok: false, status: number, detail: string, blocked: boolean}>}
 *   `blocked`: the model's own safety check refused the request.
 */
export async function drawPicture(options) {
  const first = await drawOnce(options)
  if (first.ok || first.status < 500) return first
  // The service hiccuped: ask once more before the child hears about it.
  // The caller's signal still ends the whole thing on time.
  await new Promise((r) => setTimeout(r, RETRY_WAIT_MS))
  if (options.signal?.aborted) return first
  return drawOnce(options)
}

async function drawOnce({ prompt, shape = 'page', sourceImage, signal }) {
  const model = imageModel()
  const res = await fetch(sourceImage ? EDITS_URL : GENERATIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      prompt,
      ...(sourceImage ? { images: [{ image_url: sourceImage }] } : {}),
      size: SIZES[shape],
      quality: imageQuality(),
      moderation: 'auto', // the strict setting
      // JPEG: a 1536x1024 PNG is several MB, too heavy for a phone.
      output_format: 'jpeg',
      output_compression: 90,
      n: 1,
    }),
    signal,
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    return { ok: false, status: res.status, detail, blocked: res.status === 400 && detail.includes('moderation_blocked') }
  }
  const data = await res.json()
  return {
    ok: true,
    b64: data.data?.[0]?.b64_json,
    model,
    costCents: estimateOpenAIImageCostCents(data.usage),
  }
}
