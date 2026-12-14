import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import {
  getAllowedModelProvidersFromEnv,
  getBlacklistedProvidersFromEnv,
} from '@/lib/core/config/env-flags'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { isModelBlacklisted } from '@/providers/model-blacklist'
import { isAutoModel } from '@/providers/model-lookup'
import {
  findProviderFromModel,
  getModelSunsetStatus,
  isEvaluationModel,
  isKnownModelId,
  PROVIDER_DEFINITIONS,
} from '@/providers/models'

const logger = createLogger('DeploymentDefaultModel')

/**
 * Characters a model id is spelled with. Gateway namespaces (`litellm/`, `ollama/`, …) accept any
 * name after the slash, and the resolved default is projected onto every page, so a URL or a
 * credential written there is refused rather than shown to visitors.
 */
const MODEL_ID_SHAPE = /^[\w.:-]+(?:\/[\w.:-]+)*$/

interface ResolvedDefaultModel {
  /** The settings the answer was resolved from, so a changed setting is resolved afresh. */
  inputs: string
  model: string
}

let resolved: ResolvedDefaultModel | null = null

/** The catalog's own spelling of a model id, so it matches picker options exactly. */
function canonicalModelId(model: string): string {
  const lowered = model.toLowerCase()
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    const match = provider.models.find((candidate) => candidate.id.toLowerCase() === lowered)
    if (match) return match.id
  }
  return model
}

/** Why `model` cannot be the default, or `null` when it can. */
function rejectionReason(model: string, blockedProviders: readonly string[]): string | null {
  if (!MODEL_ID_SHAPE.test(model)) return 'not shaped like a model id'
  if (isAutoModel(model) || !isKnownModelId(model)) return 'not a known model id'
  if (getModelSunsetStatus(model) === 'deprecated') return 'the provider has retired it'
  if (isEvaluationModel(model)) return 'it only serves evaluation requests, not chat'
  const provider = findProviderFromModel(model)
  if (provider && isModelProviderHidden(provider)) {
    return blockedProviders.includes(provider.toLowerCase())
      ? 'its provider is in BLACKLISTED_PROVIDERS'
      : 'its provider is not in ALLOWED_MODEL_PROVIDERS'
  }
  const ids = provider === 'ollama' ? [model, model.replace(/^ollama\//i, '')] : [model]
  if (ids.some(isModelBlacklisted)) return 'it is in BLACKLISTED_MODELS'
  return null
}

/**
 * The model the deployment runs when none is picked: `DEFAULT_MODEL` when it names a catalog
 * chat model the deployment does not hide and the provider has not retired, otherwise {@link DEFAULT_BLOCK_MODEL}. A rejected value
 * logs one warning per process rather than one per run.
 *
 * Server truth. In the browser, where server env is absent, this is always
 * {@link DEFAULT_BLOCK_MODEL}; browser code reads `defaultModel` off the deployment shape.
 */
export function resolveDeploymentDefaultModel(): string {
  const configured = env.DEFAULT_MODEL?.trim() ?? ''
  const blockedProviders = getBlacklistedProvidersFromEnv()
  const allowedProviders = getAllowedModelProvidersFromEnv()
  const inputs = [
    configured,
    blockedProviders.join(','),
    allowedProviders?.join(',') ?? '',
    env.BLACKLISTED_MODELS ?? '',
  ].join('\n')
  if (resolved?.inputs === inputs) return resolved.model

  let model = DEFAULT_BLOCK_MODEL
  if (configured) {
    const reason = rejectionReason(configured, blockedProviders)
    if (reason) {
      logger.warn('DEFAULT_MODEL is not usable, falling back to the built-in default', {
        // A value that is not shaped like a model id may be a URL or a credential.
        configured: MODEL_ID_SHAPE.test(configured) ? configured : '[redacted]',
        reason,
        fallback: DEFAULT_BLOCK_MODEL,
      })
    } else {
      model = canonicalModelId(configured)
    }
  }

  resolved = { inputs, model }
  return model
}
