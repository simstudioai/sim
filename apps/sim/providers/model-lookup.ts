/**
 * Pseudo-model id for the agent block's automatic model. Not a real catalog
 * entry: at execution time the resolver (lib/model-router) classifies the task
 * via mothership and swaps in a concrete model from the hosted Fireworks pool
 * before any provider/pricing lookup runs. Hosted Sim only.
 */
export const SIM_AUTO_MODEL_ID = 'sim-auto'

export function isAutoModel(model: string): boolean {
  return model.trim().toLowerCase() === SIM_AUTO_MODEL_ID
}

/** An Ollama model name, `[host/][namespace/]name[:tag]`: `llama3.1:8b`, `hf.co/org/model:Q4_K_M`. */
export const OLLAMA_MODEL_NAME = /^[\w.-]+(\/[\w.-]+)*(:[\w.-]+)?$/

/** The parts of a provider definition that decide which provider a model id belongs to. */
interface ProviderModelMatcher {
  models: ReadonlyArray<{ id: string }>
  modelPatterns?: readonly RegExp[]
}

/**
 * The provider a model id belongs to. Explicit provider namespaces take precedence over names
 * discovered on a local server, then an exact catalog entry, then a family pattern. Free of the
 * provider registry, so a surface holding only its projection answers by the same rule.
 */
export function findProviderForModel(
  providers: ReadonlyArray<readonly [string, ProviderModelMatcher]>,
  namespacedProviders: ReadonlySet<string>,
  model: string
): string | null {
  const normalizedModel = model.toLowerCase()

  for (const [providerId, provider] of providers) {
    if (
      namespacedProviders.has(providerId) &&
      provider.modelPatterns?.some((pattern) => pattern.test(normalizedModel))
    ) {
      return providerId
    }
  }

  for (const [providerId, provider] of providers) {
    if (
      provider.models.some((providerModel) => providerModel.id.toLowerCase() === normalizedModel)
    ) {
      return providerId
    }
  }

  /**
   * Provider patterns are cloud model-name prefixes, and no cloud model id carries an Ollama
   * `:tag`. Ollama lists every installed model with its tag (`gpt-oss:20b`, `mistral:latest`),
   * so a tagged name a pattern would claim is a local model that only shares a prefix with a
   * cloud family. The server never holds the installed list, so the name itself has to say so.
   */
  if (normalizedModel.includes(':') && OLLAMA_MODEL_NAME.test(normalizedModel)) return null

  for (const [providerId, provider] of providers) {
    if (provider.modelPatterns?.some((pattern) => pattern.test(normalizedModel))) {
      return providerId
    }
  }

  return null
}

/** Whether a model id is in the static catalog, or names a model under a dynamic provider. */
export function isKnownModelIn(
  staticModelIds: ReadonlySet<string>,
  dynamicProviders: readonly string[],
  modelId: string
): boolean {
  if (!modelId || typeof modelId !== 'string') return false
  const trimmed = modelId.trim()
  if (!trimmed) return false

  if (staticModelIds.has(trimmed.toLowerCase())) return true

  const lowered = trimmed.toLowerCase()
  for (const provider of dynamicProviders) {
    if (lowered.startsWith(`${provider}/`) && lowered.slice(provider.length + 1).trim()) return true
  }

  return false
}

/** Recognized provider namespaces accept deployment and model IDs outside the static catalog. */
export function isCustomModelIn(
  findProvider: (model: string) => string | null,
  namespacedProviders: ReadonlySet<string>,
  modelId: string
): boolean {
  const separator = modelId.indexOf('/')
  if (separator < 1 || modelId.slice(separator + 1).trim().length === 0) return false

  const providerId = findProvider(modelId)
  return providerId !== null && namespacedProviders.has(providerId)
}
