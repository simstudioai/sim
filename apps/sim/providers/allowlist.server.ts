import { EMBEDDING_PROVIDER_ALLOWLIST_IDS } from '@sim/deployment-config/env-capabilities'
import { createLogger } from '@sim/logger'
import { compareStrings } from '@sim/utils/string'
import { getAllowedModelProvidersFromEnv } from '@/lib/core/config/env-flags'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import { findProviderFromModel, PROVIDER_DEFINITIONS } from '@/providers/models'

const logger = createLogger('ModelProviderAllowlist')

/**
 * Logs at boot what a set `ALLOWED_MODEL_PROVIDERS` does that the operator may not intend: ids
 * Sim does not know (ignored, since they match no provider), a list that leaves no model provider
 * usable (every model is then hidden and refused: the setting fails closed, so a typo never
 * exposes the providers it was meant to exclude), and a default model on a hidden provider (new
 * blocks would start on a model the deployment refuses). Silent when the setting is unset.
 */
export function reportAllowedModelProviders(): void {
  const allowed = getAllowedModelProvidersFromEnv()
  if (!allowed) return

  const modelProviderIds = Object.keys(PROVIDER_DEFINITIONS)
  const knownIds = new Set<string>([
    ...modelProviderIds,
    ...Object.values(EMBEDDING_PROVIDER_ALLOWLIST_IDS),
  ])
  const unknown = allowed.filter((id) => !knownIds.has(id))
  if (unknown.length > 0) {
    logger.warn('ALLOWED_MODEL_PROVIDERS names provider ids Sim does not know; they are ignored', {
      unknown,
      known: [...knownIds].sort(compareStrings),
    })
  }

  if (modelProviderIds.every(isModelProviderHidden)) {
    logger.error(
      'ALLOWED_MODEL_PROVIDERS and BLACKLISTED_PROVIDERS leave no model provider usable, so every model is hidden and every model call is refused',
      { allowed }
    )
    return
  }

  const defaultModel = resolveDeploymentDefaultModel()
  const defaultProvider = findProviderFromModel(defaultModel)
  if (defaultProvider && isModelProviderHidden(defaultProvider)) {
    logger.warn(
      'The default model is on a provider this deployment hides, so new blocks start on a model it refuses; set DEFAULT_MODEL to a model of an allowed provider',
      { defaultModel }
    )
  }
}
