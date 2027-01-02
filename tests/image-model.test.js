import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { drawPicture, DEFAULT_IMAGE_MODEL, photoAvatarsEnabled } from '../api/_imageModel.js'
import { estimateOpenAIImageCostCents } from '../api/_usage.js'

const usage = { input_tokens: 150, input_tokens_details: { text_tokens: 150, image_tokens: 0 }, output_tokens: 664 }
let sent
let reply
const saved = { fetch: globalThis.fetch }

beforeEach(() => {
  process.env.OPENAI_API_KEY = 'openai'
  sent = []
  reply = () => new Response(JSON.stringify({ data: [{ b64_json: '/9j/AAAA' }], usage }))
  globalThis.fetch = vi.fn(async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return reply() })
})
afterEach(() => {
  globalThis.fetch = saved.fetch
  for (const k of ['IMAGE_MODEL', 'IMAGE_QUALITY', 'PHOTO_AVATARS']) delete process.env[k]
})

describe('drawPicture', () => {
  it('draws a 3:2 page and reports what it cost', async () => {
    expect(await drawPicture({ prompt: 'a fox' })).toEqual({ ok: true, b64: '/9j/AAAA', model: DEFAULT_IMAGE_MODEL, costCents: 2 })
    expect(sent[0].url).toBe('https://api.openai.com/v1/images/generations')
    expect(sent[0].body).toMatchObject({ model: DEFAULT_IMAGE_MODEL, prompt: 'a fox', size: '1536x1024', quality: 'low', moderation: 'auto', output_format: 'jpeg' })
    expect(sent[0].body.images).toBeUndefined()
  })

  it('draws a square avatar', async () => {
    await drawPicture({ prompt: 'a hero', shape: 'avatar' })
    expect(sent[0].body.size).toBe('1024x1024')
  })

  it('sends a source picture to the edits endpoint', async () => {
    await drawPicture({ prompt: 'add a hat', sourceImage: 'data:image/png;base64,AAAA' })
    expect(sent[0].url).toBe('https://api.openai.com/v1/images/edits')
    expect(sent[0].body.images).toEqual([{ image_url: 'data:image/png;base64,AAAA' }])
  })

  it('changes model and quality from the environment, with no code change', async () => {
    process.env.IMAGE_MODEL = 'next-model'
    process.env.IMAGE_QUALITY = 'medium'
    expect((await drawPicture({ prompt: 'a fox' })).model).toBe('next-model')
    expect(sent[0].body).toMatchObject({ model: 'next-model', quality: 'medium' })
  })

  it('asks once more when the service is down, and only then', async () => {
    const replies = [() => new Response('down', { status: 503 }), reply]
    reply = () => replies.shift()()
    expect((await drawPicture({ prompt: 'x' })).ok).toBe(true)
    expect(sent).toHaveLength(2)
    sent.length = 0
    reply = () => new Response('no credit', { status: 429 })
    expect(await drawPicture({ prompt: 'x' })).toMatchObject({ ok: false, status: 429 })
    expect(sent).toHaveLength(1)
  })

  it('tells a safety refusal apart from an outage', async () => {
    reply = () => new Response(JSON.stringify({ error: { code: 'moderation_blocked' } }), { status: 400 })
    expect(await drawPicture({ prompt: 'x' })).toMatchObject({ ok: false, status: 400, blocked: true })
    reply = () => new Response('down', { status: 500 })
    expect(await drawPicture({ prompt: 'x' })).toMatchObject({ ok: false, status: 500, blocked: false })
  })
})

describe('picture cost', () => {
  it('prices text, source picture and output tokens', () => {
    expect(estimateOpenAIImageCostCents({ input_tokens: 1200, input_tokens_details: { image_tokens: 1000 }, output_tokens: 664 })).toBe(3)
    expect(estimateOpenAIImageCostCents(undefined)).toBe(2)
  })
})

describe('photo avatars', () => {
  it('are off unless switched on', () => {
    expect(photoAvatarsEnabled()).toBe(false)
    process.env.PHOTO_AVATARS = 'on'
    expect(photoAvatarsEnabled()).toBe(true)
  })
})

describe('no endpoint depends on Together for pictures', () => {
  it.each(['api/generate-image.js', 'api/generate-avatar.js', 'api/school/student-avatar.js', 'api/_imageModel.js'])('%s', (f) => {
    const src = readFileSync(f, 'utf8')
    expect(src).not.toContain('api.together')
    expect(src).not.toContain('black-forest-labs')
  })
})
