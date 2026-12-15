import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import {
  getAllowedModelProvidersFromEnv,
  getBlacklistedProvidersFromEnv,
} from '@/lib/core/config/env-flags'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { DEFAULT_BLOCK_MODEL, PI_DEFAULT_MODEL } from '@/providers/default-model'
import { isModelBlacklisted } from '@/providers/model-blacklist'
import {
  findProviderFromModel,
  getModelSunsetStatus,
  isAutoModel,
  isEvaluationModel,
  isKnownModelId,
  PROVIDER_DEFINITIONS,
} from '@/providers/models'
import { isPiSupportedModel, isPiSupportedProvider } from '@/providers/pi-providers'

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
 * The default model of each provider `ALLOWED_MODEL_PROVIDERS` names, in the order the operator
 * listed them, skipping the ones the deployment cannot run (a gateway with no default, a provider
 * `BLACKLISTED_PROVIDERS` also hides). Empty when the allowlist is unset: a deployment that only
 * blacklists providers has no allowed provider to prefer.
 */
function allowedProviderDefaults(
  allowedProviders: readonly string[] | null,
  blockedProviders: readonly string[]
): string[] {
  if (!allowedProviders) return []
  return allowedProviders
    .map((providerId) => PROVIDER_DEFINITIONS[providerId]?.defaultModel ?? '')
    .filter((model) => model !== '' && rejectionReason(model, blockedProviders) === null)
}

/**
 * The model the deployment runs when none is picked: `DEFAULT_MODEL` when it names a catalog
 * chat model the deployment does not hide and the provider has not retired, otherwise
 * {@link DEFAULT_BLOCK_MODEL}. When `ALLOWED_MODEL_PROVIDERS` or `BLACKLISTED_PROVIDERS` hides
 * the built-in default too, it is the default model of the first provider the allowlist names
 * that the deployment can run; with no such provider it stays {@link DEFAULT_BLOCK_MODEL}, which
 * the deployment refuses (`reportAllowedModelProviders` says so at startup). A rejected
 * `DEFAULT_MODEL` logs one warning per process rather than one per run.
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

  const builtIn =
    rejectionReason(DEFAULT_BLOCK_MODEL, blockedProviders) === null
      ? DEFAULT_BLOCK_MODEL
      : (allowedProviderDefaults(allowedProviders, blockedProviders)[0] ?? DEFAULT_BLOCK_MODEL)
  let model = builtIn
  if (configured) {
    const reason = rejectionReason(configured, blockedProviders)
    if (reason) {
      logger.warn('DEFAULT_MODEL is not usable, falling back to the built-in default', {
        // A value that is not shaped like a model id may be a URL or a credential.
        configured: MODEL_ID_SHAPE.test(configured) ? configured : '[redacted]',
        reason,
        fallback: builtIn,
      })
    } else {
      model = canonicalModelId(configured)
    }
  }

  resolved = { inputs, model }
  return model
}

/**
 * The model a Pi Coding Agent block runs when none is picked, or `null` when the deployment
 * allows no model Pi can run (Pi runs only the providers in `PI_PROVIDER_CONFIGS`, never Bedrock,
 * Vertex or Azure). In order, the first that `isUsable` accepts and the deployment can run:
 * {@link PI_DEFAULT_MODEL}, the deployment's default model, {@link DEFAULT_BLOCK_MODEL}, then the
 * default model of each provider `ALLOWED_MODEL_PROVIDERS` names that Pi supports. With nothing
 * restricted that is always {@link PI_DEFAULT_MODEL}.
 *
 * @param isUsable - A further gate, such as a permission group's model policy.
 */
export function resolvePiDefaultModel(
  isUsable: (model: string) => boolean = () => true
): string | null {
  const blockedProviders = getBlacklistedProvidersFromEnv()
  const allowedPiProviders =
    getAllowedModelProvidersFromEnv()?.filter(isPiSupportedProvider) ?? null
  const candidates = [
    PI_DEFAULT_MODEL,
    resolveDeploymentDefaultModel(),
    DEFAULT_BLOCK_MODEL,
    ...allowedProviderDefaults(allowedPiProviders, blockedProviders),
  ]
  return (
    candidates.find((model) => {
      const provider = findProviderFromModel(model)
      return (
        provider !== null &&
        isPiSupportedModel(provider, model) &&
        rejectionReason(model, blockedProviders) === null &&
        isUsable(model)
      )
    }) ?? null
  )
}

/**
 * {@link resolvePiDefaultModel}, failing with the reason when the deployment allows no model
 * Pi can run, so a Pi block left without a model never runs one the deployment refuses.
 */
export function requirePiDefaultModel(): string {
  const model = resolvePiDefaultModel()
  if (model) return model
  throw new Error(
    'The Pi Coding Agent has no model to run: none of the model providers it supports is allowed on this deployment (ALLOWED_MODEL_PROVIDERS, BLACKLISTED_PROVIDERS or BLACKLISTED_MODELS).'
  )
}
