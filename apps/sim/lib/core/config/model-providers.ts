import {
  getAllowedModelProvidersFromEnv,
  getBlacklistedProvidersFromEnv,
} from '@/lib/core/config/env-flags'

/**
 * Allowlist ids for the vendors Sim sends model data to that are not model providers: Cohere
 * (embeddings, reranking), Perplexity (embeddings), Mistral OCR on Azure, and fal (Copilot audio
 * and video generation).
 */
export const NON_MODEL_PROVIDER_ALLOWLIST_IDS = [
  'cohere',
  'perplexity',
  'azure-mistral',
  'falai',
] as const

/**
 * Whether `ALLOWED_MODEL_PROVIDERS` lets the deployment send data to `providerId`: true when the
 * setting is unset or lists it. `BLACKLISTED_PROVIDERS` is not consulted: this is the check for
 * vendor calls the blacklist does not govern (OCR, reranking, Copilot media), which the allowlist
 * keeps on the listed vendors and the blacklist leaves running.
 */
export function isModelProviderAllowlisted(providerId: string): boolean {
  const allowed = getAllowedModelProvidersFromEnv()
  return allowed === null || allowed.includes(providerId.toLowerCase())
}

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
  if (getBlacklistedProvidersFromEnv().includes(providerId.toLowerCase())) return true
  return !isModelProviderAllowlisted(providerId)
}
