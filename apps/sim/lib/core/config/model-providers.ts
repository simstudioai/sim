import {
  getAllowedModelProvidersFromEnv,
  getBlacklistedProvidersFromEnv,
} from '@/lib/core/config/env-flags'

/**
 * Whether the deployment hides model provider `providerId` from pickers and model lists and
 * refuses to run it: `BLACKLISTED_PROVIDERS` names it, or `ALLOWED_MODEL_PROVIDERS` is set and
 * leaves it out. A provider Sim adds later is therefore hidden on an allowlisted deployment until
 * the operator lists it. Every provider-level visibility and execution check goes through here,
 * so the two settings cannot disagree between surfaces.
 *
 * Reads server env: in the browser both settings are absent and nothing is hidden, so browser
 * code learns the hidden providers from the server (`/api/settings/allowed-providers`).
 */
export function isModelProviderHidden(providerId: string): boolean {
  const id = providerId.toLowerCase()
  if (getBlacklistedProvidersFromEnv().includes(id)) return true
  const allowed = getAllowedModelProvidersFromEnv()
  return allowed !== null && !allowed.includes(id)
}
