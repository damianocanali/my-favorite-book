// The text-to-image model on Together's serverless tier, in one place so a
// future swap is a one-line change.
//
// Together emailed on 2026-12-08 that black-forest-labs/FLUX.2-dev leaves
// serverless inference on 2027-01-04; after that every call errors (this
// app would show it as a 502). FLUX.2-pro is the same model family, so the
// FLUX prompts in lib/imageScene.js and lib/avatarPrompt.js carry over.
//
// FLUX.2-pro picks its own step count and does not take `steps`; FLUX.2-dev
// and FLUX.2-flex do. textToImageParams() adds `steps` only where it applies.
// Photo edits stay on FLUX.1-kontext-pro (not part of that notice).
export const TEXT_TO_IMAGE_MODEL = 'black-forest-labs/FLUX.2-pro'

const STEPS_BY_MODEL = {
  'black-forest-labs/FLUX.2-dev': 28,
  'black-forest-labs/FLUX.2-flex': 28,
}

export function textToImageParams(model = TEXT_TO_IMAGE_MODEL) {
  const steps = STEPS_BY_MODEL[model]
  return steps ? { steps } : {}
}
