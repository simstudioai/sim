import { isModelProviderAllowlisted } from '@/lib/core/config/model-providers'
import { isAutoModel } from '@/providers/model-lookup'
import { findProviderFromModel } from '@/providers/models'

/**
 * Why the deployment refuses to offer or accept `model` where it is written (Copilot and API
 * edits, the block catalog), or `null` when it allows it: `ALLOWED_MODEL_PROVIDERS` leaves out
 * its provider. `BLACKLISTED_*` is not applied here, since those surfaces never applied it and an
 * unset allowlist must leave them as they were. An id no provider claims is judged as Ollama's,
 * where `getProviderFromModel` sends it; sim-auto is never refused here, since the model router
 * picks its provider at run time.
 *
 * Server truth, like the setting it reads; in the browser nothing is hidden.
 */
export function hiddenModelReason(model: string): string | null {
  if (isAutoModel(model)) return null
  const provider = findProviderFromModel(model) ?? 'ollama'
  return isModelProviderAllowlisted(provider)
    ? null
    : `this deployment does not offer ${provider} models`
}
