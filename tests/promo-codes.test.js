// Free-access and 15%-off codes: the Stripe setup script, the checkout they
// are typed into, and what the webhooks do with a $0 or cancelled purchase.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { planCodes, run } from '../scripts/setup-promo-codes.mjs'

const ENV = {
  STRIPE_PRICE_FAMILY_MONTHLY: 'price_fm', STRIPE_PRICE_FAMILY_ANNUAL: 'price_fa',
  STRIPE_PRICE_TEACHER_MONTHLY: 'price_tm', STRIPE_PRICE_TEACHER_ANNUAL: 'price_ta',
}
const PRODUCT = { price_fm: 'prod_family', price_fa: 'prod_family', price_tm: 'prod_teacher', price_ta: 'prod_teacher' }

function fakeStripe(existing = {}) {
  return {
    prices: { retrieve: vi.fn(async (id) => ({ id, product: PRODUCT[id] })) },
    coupons: { create: vi.fn(async (p) => ({ id: `co_${p.percent_off}`, ...p })) },
    promotionCodes: {
      list: vi.fn(async ({ code }) => ({ data: existing[code] ? [{ promotion: { coupon: existing[code] } }] : [] })),
      create: vi.fn(async (p) => ({ id: `promo_${p.code}` })),
    },
  }
}
const go = async (args, stripe) => {
  const lines = []
  await run({ argv: args, env: ENV, stripe, log: (l) => lines.push(l) })
  return lines.join('\n')
}

describe('setup-promo-codes', () => {
  it('creates nothing without --apply', async () => {
    const stripe = fakeStripe()
    expect(await go(['--free', 'TESTFREE', '--off', 'TEST15'], stripe)).toContain('Dry run')
    expect(stripe.coupons.create).not.toHaveBeenCalled()
    expect(stripe.promotionCodes.create).not.toHaveBeenCalled()
  })
  it('--apply: free is 100% off Family with a cap, 15% covers both plans', async () => {
    const stripe = fakeStripe()
    const out = await go(['--free', 'testfree', '--off', 'TEST15', '--apply'], stripe)
    expect(stripe.coupons.create.mock.calls.map(([p]) => p)).toMatchObject([
      { percent_off: 100, duration: 'repeating', duration_in_months: 3, applies_to: { products: ['prod_family'] } },
      { percent_off: 15, duration: 'repeating', duration_in_months: 12, applies_to: { products: ['prod_family', 'prod_teacher'] } },
    ])
    expect(stripe.promotionCodes.create.mock.calls.map(([p]) => p)).toEqual([
      { promotion: { type: 'coupon', coupon: 'co_100' }, code: 'TESTFREE', max_redemptions: 50 },
      { promotion: { type: 'coupon', coupon: 'co_15' }, code: 'TEST15' },
    ])
    expect(out).toContain('ANNUAL')
  })
  it('leaves an identical code alone and refuses a clashing one before creating any', async () => {
    const same = fakeStripe({ TEST15: { percent_off: 15, duration: 'repeating', duration_in_months: 12 } })
    expect(await go(['--off', 'TEST15', '--apply'], same)).toContain('left alone')
    expect(same.promotionCodes.create).not.toHaveBeenCalled()
    const clash = fakeStripe({ TEST15: { percent_off: 50, duration: 'forever', duration_in_months: null } })
    await expect(go(['--free', 'TESTFREE', '--off', 'TEST15', '--apply'], clash)).rejects.toThrow('different terms')
    expect(clash.coupons.create).not.toHaveBeenCalled()
  })
  it('rejects codes App Store Connect would not take, and bad options', () => {
    expect(() => planCodes(['--off', 'BOOK-15'])).toThrow('no dashes')
    expect(() => planCodes([])).toThrow('Nothing to create')
    expect(() => planCodes(['--off', 'TEST15', '--off-months', '0'])).toThrow('whole number')
    expect(() => planCodes(['--off', 'TEST15', '--expires', '2020-01-01'])).toThrow('in the past')
    expect(() => planCodes(['--off', 'SAME1', '--free', 'same1'])).toThrow('different codes')
  })
})

describe('create-checkout', () => {
  const saved = { ...process.env }
  let session
  beforeEach(() => {
    vi.resetModules()
    vi.doMock('../api/_auth.js', () => ({ verifyJwt: async () => ({ ok: true, userId: 'u1', email: 'parent@example.com' }) }))
    vi.doMock('../api/_school.js', () => ({ rejectStudent: () => null }))
    Object.assign(process.env, ENV, { STRIPE_SECRET_KEY: 'sk_test_stub' })
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      session = Object.fromEntries(new URLSearchParams(init.body))
      return new Response(JSON.stringify({ url: 'https://checkout.stripe.com/x' }))
    }))
  })
  afterEach(() => {
    vi.doUnmock('../api/_auth.js')
    vi.doUnmock('../api/_school.js')
    vi.unstubAllGlobals()
    for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  })
  const checkout = async (planName) => (await import('../api/create-checkout.js')).default(new Request('https://mybooklab.app/api/create-checkout', {
    method: 'POST', body: JSON.stringify({ planName, billing: 'monthly' }),
  }))

  it('family: takes a code, and a $0 total needs no card', async () => {
    expect((await checkout('family')).status).toBe(200)
    expect(session).toMatchObject({ allow_promotion_codes: 'true', payment_method_collection: 'if_required' })
  })
  it('teacher: the 14-day trial still collects a card', async () => {
    expect((await checkout('teacher')).status).toBe(200)
    expect(session).toMatchObject({ allow_promotion_codes: 'true', 'subscription_data[trial_period_days]': '14' })
    expect(session).not.toHaveProperty('payment_method_collection')
  })
})

describe('RevenueCat webhook: turning off auto-renew', () => {
  let writes
  beforeEach(() => {
    vi.resetModules()
    process.env.REVENUECAT_WEBHOOK_SECRET = 'rc'
    writes = []
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (String(url).includes('/rest/v1/subscriptions')) writes.push(JSON.parse(init.body))
      return new Response('[]')
    }))
  })
  afterEach(() => { delete process.env.REVENUECAT_WEBHOOK_SECRET; vi.unstubAllGlobals() })
  const hook = async (event) => (await import('../api/revenuecat-webhook.js')).default(new Request('https://mybooklab.app/api/revenuecat-webhook', {
    method: 'POST', headers: { authorization: 'Bearer rc' },
    body: JSON.stringify({ event: { id: 'e1', app_user_id: 'u1', product_id: 'com.myfavoritebook.app.family.monthly.v2', ...event } }),
  }))

  it('keeps access until EXPIRATION', async () => {
    expect((await hook({ type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE' })).status).toBe(200)
    expect(writes).toHaveLength(0)
    await hook({ type: 'EXPIRATION' })
    expect(writes).toMatchObject([{ user_id: 'u1', plan: 'free', status: 'expired' }])
  })
  it('a refund ends access at once', async () => {
    await hook({ type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT' })
    expect(writes).toMatchObject([{ user_id: 'u1', plan: 'free', status: 'canceled' }])
  })
})
