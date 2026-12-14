import { filterUndefined } from '@sim/utils/object'
import type { ModelCapabilities, ModelDefinition, ProviderDefinition } from '@/providers/models'
import type { ModelPricing } from '@/providers/types'

/** Rates copied from the mirrored model; only the date they were checked on the reseller's page. */
type SourceRates = Pick<ModelPricing, 'updatedAt'> &
  Partial<Record<Exclude<keyof ModelPricing, 'updatedAt'>, never>>

/**
 * A reseller's listing of a model another provider in `models.ts` declares in full. Only
 * `contextWindow`, `releaseDate`, the capabilities, and the rates come from that model.
 * Lifecycle and promotion flags never do: each host retires and features models on its own.
 */
interface ModelMirror extends Partial<Omit<ModelDefinition, 'id' | 'pricing' | 'capabilities'>> {
  /** Id of the model this listing copies. */
  mirrorOf: string
  id: string
  /** Full rates replace the mirrored ones entirely, so no tier or cached rate is left behind. */
  pricing: ModelPricing | SourceRates
  /** Each key replaces the mirrored capability whole; `undefined` drops it. */
  capabilities?: ModelCapabilities
}

export interface ProviderDeclaration extends Omit<ProviderDefinition, 'models'> {
  models: (ModelDefinition | ModelMirror)[]
}

/** Expands every {@link ModelMirror} into a full model, keeping provider and model order. */
export function resolveProviderDeclarations(
  declarations: Record<string, ProviderDeclaration>
): Record<string, ProviderDefinition> {
  const declaredModels = new Map<string, ModelDefinition>()
  for (const provider of Object.values(declarations)) {
    for (const model of provider.models) {
      if (!('mirrorOf' in model)) declaredModels.set(model.id, model)
    }
  }

  const resolveModel = (model: ModelDefinition | ModelMirror): ModelDefinition => {
    if (!('mirrorOf' in model)) return model
    const { mirrorOf, pricing, capabilities, ...listing } = model
    const source = declaredModels.get(mirrorOf)
    if (!source) throw new Error(`Model "${model.id}" mirrors undeclared model "${mirrorOf}"`)
    return {
      contextWindow: source.contextWindow,
      releaseDate: source.releaseDate,
      ...listing,
      pricing:
        pricing.input === undefined ? { ...source.pricing, updatedAt: pricing.updatedAt } : pricing,
      capabilities: filterUndefined({ ...source.capabilities, ...capabilities }),
    }
  }

  return Object.fromEntries(
    Object.entries(declarations).map(([providerId, provider]) => [
      providerId,
      { ...provider, models: provider.models.map(resolveModel) },
    ])
  )
}
