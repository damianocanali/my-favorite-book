// Helper for logging paid-provider API calls into the `usage_log` table.
// All API endpoints that hit Anthropic or OpenAI images should call logUsage
// after a successful response so the owner cost dashboard has real data.
//
// Pricing is HARDCODED here; update when providers change rates. These are
// estimates intended for monitoring, not invoicing.

// Anthropic — per 1M tokens, USD cents (×100 from $/1M).
// Source: anthropic.com/pricing as of 2026-04. Update when changed.
const ANTHROPIC_PRICES = {
  'claude-haiku-4-5-20251001':   { input: 100, output: 500 },     // $1.00 / $5.00 per 1M
  'claude-sonnet-4-6':           { input: 300, output: 1500 },    // $3.00 / $15.00 per 1M
  'claude-opus-4-7':             { input: 1500, output: 7500 },   // $15.00 / $75.00 per 1M
}

// OpenAI images — per 1M tokens, USD cents. Same rates for gpt-image-2.5 and
// 2.6 (flare and sunburst). Source: developers.openai.com/api/docs/pricing,
// checked 2026-12-26. Update when changed.
const OPENAI_IMAGE_RATES = { textInput: 500, imageInput: 800, output: 3000 }
// Used only if a response carries no usage: about one low-quality picture.
const OPENAI_IMAGE_FALLBACK_CENTS = 2

export function estimateAnthropicCostCents({ model, input_tokens = 0, output_tokens = 0 }) {
  const rates = ANTHROPIC_PRICES[model]
  if (!rates) return 0
  // tokens × cents-per-1M / 1_000_000, integer cents
  const cents = (input_tokens * rates.input + output_tokens * rates.output) / 1_000_000
  return Math.max(0, Math.round(cents))
}

/// Cost of one image call from the `usage` object OpenAI returns with it.
export function estimateOpenAIImageCostCents(usage) {
  if (!usage?.output_tokens) return OPENAI_IMAGE_FALLBACK_CENTS
  const image = usage.input_tokens_details?.image_tokens ?? 0
  const text = Math.max(0, (usage.input_tokens ?? 0) - image)
  const r = OPENAI_IMAGE_RATES
  return Math.round((text * r.textInput + image * r.imageInput + usage.output_tokens * r.output) / 1_000_000)
}

// Fire-and-forget write to usage_log. Never throws — observability must not
// break the request path. Safe to call from Edge runtime.
export async function logUsage({ service, feature, model, user_id = null, input_tokens = null, output_tokens = null, images = null, cost_cents = 0 }) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceKey) return

  try {
    await fetch(`${supabaseUrl}/rest/v1/usage_log`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        service, feature, model, user_id,
        input_tokens, output_tokens, images, cost_cents,
      }),
    })
  } catch {
    // Swallow — this is observability, not a critical path.
  }
}
