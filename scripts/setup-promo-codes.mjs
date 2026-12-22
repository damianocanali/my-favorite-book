// scripts/setup-promo-codes.mjs
//
// Creates the WEB (Stripe) half of a "free access" code and a "15% off" code.
// The iOS half is made by hand in App Store Connect with the same words:
// docs/runbooks/promo-codes.md.
//
// This repo is public: never write a real code into a file here. Pass it on
// the command line.
//
//   STRIPE_SECRET_KEY=sk_live_... \
//   STRIPE_PRICE_FAMILY_MONTHLY=price_... STRIPE_PRICE_FAMILY_ANNUAL=price_... \
//   STRIPE_PRICE_TEACHER_MONTHLY=price_... STRIPE_PRICE_TEACHER_ANNUAL=price_... \
//   node scripts/setup-promo-codes.mjs --free <CODE> --off <CODE> [options]
//
// Prints what it would create. Add --apply to create it.
//
//   --free <CODE>       100% off, Family plan only
//   --free-months <n>   how long it is free (default 3)
//   --free-max <n>      how many families can use it (default 50)
//   --off <CODE>        15% off, Family and Teacher plans
//   --off-months <n>    how long the discount lasts (default 12)
//   --off-max <n>       how many people can use it (default: no limit)
//   --expires <date>    last day either code can be redeemed, YYYY-MM-DD
//
// Safe to run twice: a code that already exists with the same terms is left
// alone; one with different terms stops the script.

import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import Stripe from 'stripe'

const APP_STORE_ID = '6761641708'
const FAMILY = ['STRIPE_PRICE_FAMILY_MONTHLY', 'STRIPE_PRICE_FAMILY_ANNUAL']
const TEACHER = ['STRIPE_PRICE_TEACHER_MONTHLY', 'STRIPE_PRICE_TEACHER_ANNUAL']

// Letters and digits only: Stripe also takes dashes, App Store Connect
// doesn't, and the same word has to work on both.
function readCode(raw, flag) {
  const code = raw.toUpperCase()
  if (!/^[A-Z0-9]{4,64}$/.test(code)) throw new Error(`--${flag}: use 4-64 letters and digits, no dashes or spaces`)
  return code
}

function readCount(raw, flag) {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${flag} must be a whole number above 0`)
  return n
}

export function planCodes(argv, now = new Date()) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      free: { type: 'string' },
      'free-months': { type: 'string', default: '3' },
      'free-max': { type: 'string', default: '50' },
      off: { type: 'string' },
      'off-months': { type: 'string', default: '12' },
      'off-max': { type: 'string' },
      expires: { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
  })
  if (!v.free && !v.off) throw new Error('Nothing to create: pass --free <CODE> and/or --off <CODE>')

  let expiresAt
  if (v.expires) {
    const end = new Date(`${v.expires}T23:59:59Z`)
    if (Number.isNaN(end.getTime())) throw new Error('--expires must be YYYY-MM-DD')
    if (end <= now) throw new Error('--expires is in the past')
    expiresAt = Math.floor(end.getTime() / 1000)
  }

  const codes = []
  if (v.free) {
    codes.push({
      code: readCode(v.free, 'free'),
      name: 'My Book Lab: free access',
      percentOff: 100,
      months: readCount(v['free-months'], 'free-months'),
      max: readCount(v['free-max'], 'free-max'),
      priceEnvs: FAMILY,
      expiresAt,
    })
  }
  if (v.off) {
    codes.push({
      code: readCode(v.off, 'off'),
      name: 'My Book Lab: 15% off',
      percentOff: 15,
      months: readCount(v['off-months'], 'off-months'),
      max: v['off-max'] ? readCount(v['off-max'], 'off-max') : undefined,
      priceEnvs: [...FAMILY, ...TEACHER],
      expiresAt,
    })
  }
  if (codes.length === 2 && codes[0].code === codes[1].code) throw new Error('--free and --off need different codes')
  return { apply: v.apply, codes }
}

const sameTerms = (coupon, c) =>
  coupon?.percent_off === c.percentOff && coupon.duration === 'repeating' && coupon.duration_in_months === c.months

export async function run({ argv, env, stripe, log = console.log, now }) {
  const { apply, codes } = planCodes(argv, now)

  // Coupons are limited by product, so look up which product each price is on.
  const products = {}
  for (const name of new Set(codes.flatMap((c) => c.priceEnvs))) {
    if (!env[name]) throw new Error(`${name} is not set (copy it from Vercel > Settings > Environment Variables)`)
    const price = await stripe.prices.retrieve(env[name])
    products[name] = typeof price.product === 'string' ? price.product : price.product.id
  }

  // Check every code before creating any, so a clash can't leave half a set.
  const todo = []
  for (const c of codes) {
    const found = await stripe.promotionCodes.list({ code: c.code, active: true, limit: 1, expand: ['data.promotion.coupon'] })
    const existing = found.data[0]
    if (existing && !sameTerms(existing.promotion?.coupon, c)) {
      throw new Error(`${c.code} already exists in Stripe with different terms. Deactivate it in the Dashboard first, or pick another code.`)
    }
    todo.push({ ...c, exists: !!existing })
  }

  log(apply ? 'Creating:' : 'Dry run, nothing created. Add --apply to create:')
  for (const c of todo) {
    const until = c.expiresAt ? new Date(c.expiresAt * 1000).toISOString().slice(0, 10) : 'no end date'
    log(`\n${c.code}: ${c.percentOff}% off for ${c.months} month(s), ${c.max ?? 'unlimited'} uses, redeem by: ${until}`)
    if (c.percentOff === 100 && products[FAMILY[0]] === products[FAMILY[1]]) {
      // The discount covers any invoice raised inside the window, and an
      // annual plan raises its whole year on day one.
      log('  Note: someone who picks the ANNUAL plan with this code gets the whole first year free.')
    }
    if (c.exists) {
      log('  Already in Stripe with these terms, left alone.')
    } else if (apply) {
      const coupon = await stripe.coupons.create({
        name: c.name,
        percent_off: c.percentOff,
        duration: 'repeating',
        duration_in_months: c.months,
        applies_to: { products: [...new Set(c.priceEnvs.map((n) => products[n]))] },
      })
      const promo = await stripe.promotionCodes.create({
        promotion: { type: 'coupon', coupon: coupon.id },
        code: c.code,
        ...(c.max ? { max_redemptions: c.max } : {}),
        ...(c.expiresAt ? { expires_at: c.expiresAt } : {}),
      })
      log(`  Created ${promo.id} (coupon ${coupon.id})`)
    }
    log(`  iPhone link, once the same code exists in App Store Connect:\n  https://apps.apple.com/redeem?ctx=offercodes&id=${APP_STORE_ID}&code=${c.code}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set')
    await run({ argv: process.argv.slice(2), env: process.env, stripe: new Stripe(process.env.STRIPE_SECRET_KEY) })
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
