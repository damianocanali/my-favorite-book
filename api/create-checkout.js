export const config = { runtime: 'edge' }

import { handleCors, withCors } from './_rateLimit.js'
import { verifyJwt } from './_auth.js'
import { checkoutBaseUrl } from './_origin.js'
import { rejectStudent } from './_school.js'

// Creates a Stripe Checkout session and returns the redirect URL.
// Price IDs are resolved server-side — never exposed to the browser.
// User identity comes from the verified JWT, never from the body.

const PRICE_MAP = {
  family_monthly:  'STRIPE_PRICE_FAMILY_MONTHLY',
  family_annual:   'STRIPE_PRICE_FAMILY_ANNUAL',
  teacher_monthly: 'STRIPE_PRICE_TEACHER_MONTHLY',
  teacher_annual:  'STRIPE_PRICE_TEACHER_ANNUAL',
}

async function stripePost(path, params) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
  })
  return res.json()
}

export default async function handler(req) {
  const corsResponse = handleCors(req)
  if (corsResponse) return corsResponse

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  if (!process.env.STRIPE_SECRET_KEY) {
    return new Response(JSON.stringify({ error: 'Payments not configured' }), {
      status: 503, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  const auth = await verifyJwt(req)
  if (!auth.ok) return auth.response
  const blocked = rejectStudent(auth, req)
  if (blocked) return blocked
  const { userId, email } = auth

  if (!email) {
    return new Response(JSON.stringify({ error: 'Account has no email on file' }), {
      status: 400, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  const { planName, billing } = await req.json().catch(() => ({}))
  if (!planName || !billing) {
    return new Response(JSON.stringify({ error: 'planName and billing are required' }), {
      status: 400, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  // Look up the Stripe price ID from server-side env vars
  const envKey = PRICE_MAP[`${planName}_${billing}`]
  const priceId = envKey && process.env[envKey]

  if (!priceId) {
    return new Response(JSON.stringify({ error: 'Pricing not configured for this plan' }), {
      status: 503, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  const origin = checkoutBaseUrl(req)

  const session = await stripePost('checkout/sessions', {
    mode: 'subscription',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    customer_email: email,
    'metadata[user_id]': userId,
    'metadata[plan]': planName,
    'subscription_data[metadata][user_id]': userId,
    'subscription_data[metadata][plan]': planName,
    ...(planName === 'teacher' ? { 'subscription_data[trial_period_days]': '14' } : {}),
    success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/pricing`,
    allow_promotion_codes: 'true',
    // A 100%-off code makes the total due $0, and a "free" code that still
    // demands a card isn't free: Stripe then skips the card. A normal checkout
    // is unchanged (something is due, so the card is collected). Not for the
    // teacher plan: its 14-day trial is also $0 due today, and that trial must
    // keep collecting a card.
    ...(planName === 'teacher' ? {} : { payment_method_collection: 'if_required' }),
    'phone_number_collection[enabled]': 'false',
  })

  if (session.error) {
    return new Response(JSON.stringify({ error: session.error.message }), {
      status: 400, headers: withCors({ 'Content-Type': 'application/json' }, req),
    })
  }

  return new Response(JSON.stringify({ url: session.url }), {
    status: 200, headers: withCors({ 'Content-Type': 'application/json' }, req),
  })
}
