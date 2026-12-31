import { describe, expect, it } from 'vitest'
import {
  findProviderFromModel,
  getBaseModelProviders,
  getGatewayCatalogModelId,
  getHostedModels,
  getModelCapabilities,
  getModelPricing,
  getModelSuccessor,
  getProviderFromModel,
  getProviderModels,
  getReasoningEffortValuesForModel,
  getStaticProviderModels,
  getThinkingLevelsForModel,
  isCustomModelId,
  isKnownModelId,
  isModelDeprecated,
  orderModelIdsByReleaseDate,
  PROVIDER_DEFINITIONS,
  updateBasetenModels,
  updateFireworksModels,
  updateOllamaModels,
  updateTogetherModels,
} from '@/providers/models'

describe('custom cloud model routing', () => {
  it.each([
    'ollama',
    'ollama-cloud',
    'vllm',
    'litellm',
    'openrouter',
    'fireworks',
    'together',
    'baseten',
    'vercel-ai-gateway',
    'scaleway',
  ] as const)(
    'accepts new model IDs in the %s namespace without accepting an empty ID',
    (provider) => {
      expect(findProviderFromModel(`${provider.toUpperCase()}/Org/CustomModel`)).toBe(provider)
      expect(isKnownModelId(`${provider}/Org/CustomModel`)).toBe(true)
      expect(isKnownModelId(`${provider}/`)).toBe(false)
      expect(isKnownModelId(`${provider}/ `)).toBe(false)
    }
  )

  it('keeps explicit provider namespaces authoritative over discovered local model names', () => {
    const originalModels = PROVIDER_DEFINITIONS.ollama.models
    try {
      updateOllamaModels([
        'azure/MyDeployment',
        'bedrock/CustomModel',
        'vertex/CustomModel',
        'openrouter/Org/CustomModel',
        'groq/Org/CustomModel',
        'cerebras/CustomModel',
      ])
      expect(findProviderFromModel('azure/MyDeployment')).toBe('azure-openai')
      expect(findProviderFromModel('bedrock/CustomModel')).toBe('bedrock')
      expect(findProviderFromModel('vertex/CustomModel')).toBe('vertex')
      expect(findProviderFromModel('openrouter/Org/CustomModel')).toBe('openrouter')
      expect(findProviderFromModel('groq/Org/CustomModel')).toBe('groq')
      expect(findProviderFromModel('cerebras/CustomModel')).toBe('cerebras')
    } finally {
      PROVIDER_DEFINITIONS.ollama.models = originalModels
    }
  })

  it.each([
    ['azure/MyDeployment', 'azure-openai'],
    ['AZURE/MyDeployment', 'azure-openai'],
    ['azure-anthropic/MyDeployment', 'azure-anthropic'],
    ['bedrock/custom-model:0', 'bedrock'],
    ['BEDROCK/custom-model:0', 'bedrock'],
    ['vertex/publishers/google/models/custom-gemini', 'vertex'],
    ['VERTEX/CustomModel', 'vertex'],
    ['GROQ/Org/CustomModel', 'groq'],
    ['CEREBRAS/CustomModel', 'cerebras'],
    ['NVIDIA/CustomModel', 'nvidia'],
  ])('routes %s without requiring a catalog entry', (model, provider) => {
    expect(findProviderFromModel(model)).toBe(provider)
    expect(isCustomModelId(model)).toBe(true)
    expect(isKnownModelId(model)).toBe(false)
    expect(getModelPricing(model)).toBeNull()
    expect(getHostedModels()).not.toContain(model)
  })

  it.each([
    'azure/',
    'azure/ ',
    'azure-anthropic/',
    'bedrock/',
    'vertex/',
    'groq/',
    'cerebras/',
    'nvidia/',
    'unknown/model',
    'gpt-100/model',
    'mistral/model',
  ])('does not accept an empty or unrecognized namespace as a custom model: %s', (model) => {
    expect(isCustomModelId(model)).toBe(false)
  })

  it('keeps catalog name typos distinct from custom reseller IDs', () => {
    expect(isCustomModelId('claude-sonnet-4.6')).toBe(false)
    expect(isCustomModelId('gpt-100-ultra')).toBe(false)
  })
})

describe('tagged Ollama model names that share a cloud prefix', () => {
  it.each(['gpt-oss:20b', 'mistral:latest', 'GPT-OSS:120B', 'claude-local:7b'])(
    'leaves %s unclaimed, so it runs on Ollama with no cloud capabilities',
    (model) => {
      expect(findProviderFromModel(model)).toBeNull()
      expect(getProviderFromModel(model)).toBe('ollama')
      expect(getModelCapabilities(model)).toBeNull()
    }
  )

  it('still resolves untagged cloud ids, namespaced tags, and catalog ids by their provider', () => {
    expect(findProviderFromModel('gpt-oss-custom')).toBe('openai')
    expect(findProviderFromModel('mistral-large-latest')).toBe('mistral')
    expect(findProviderFromModel('ollama/gpt-oss:20b')).toBe('ollama')
    expect(findProviderFromModel('openrouter/org/model:free')).toBe('openrouter')
    expect(findProviderFromModel('bedrock/amazon.nova-lite-v1:0')).toBe('bedrock')
    expect(getModelCapabilities('ollama/gpt-oss:20b')).toEqual(
      PROVIDER_DEFINITIONS.ollama.capabilities
    )
  })
})

describe('catalog featured model metadata', () => {
  it('defines at most one active featured model per provider', () => {
    for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
      const featuredModels = provider.models.filter((model) => model.featured)

      expect(featuredModels.length).toBeLessThanOrEqual(1)
      expect(featuredModels.every((model) => model.sunset === undefined)).toBe(true)
    }
  })
})

const DYNAMIC_PROVIDERS = new Set([
  'ollama',
  'ollama-cloud',
  'vllm',
  'litellm',
  'openrouter',
  'fireworks',
  'together',
  'baseten',
  'vercel-ai-gateway',
  'scaleway',
])

function firstDeprecatedModelId(): string | undefined {
  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if (DYNAMIC_PROVIDERS.has(providerId)) continue
    const dep = provider.models.find((m) => m.sunset)
    if (dep) return dep.id
  }
  return undefined
}

/** Maps a lowercased model ID to its provider's index in the catalog. */
const PROVIDER_INDEX_BY_MODEL = new Map<string, number>()
/** Maps a lowercased model ID to its release time (ms), or null when undated. */
const RELEASE_TIME_BY_MODEL = new Map<string, number | null>()
for (const [providerIndex, provider] of Object.values(PROVIDER_DEFINITIONS).entries()) {
  for (const model of provider.models) {
    const id = model.id.toLowerCase()
    PROVIDER_INDEX_BY_MODEL.set(id, providerIndex)
    RELEASE_TIME_BY_MODEL.set(id, model.releaseDate ? Date.parse(model.releaseDate) : null)
  }
}

describe('orderModelIdsByReleaseDate', () => {
  it('keeps provider grouping order intact', () => {
    const ordered = orderModelIdsByReleaseDate(Object.keys(getBaseModelProviders()))
    let lastProviderIndex = -1
    const seenProviders = new Set<number>()
    for (const id of ordered) {
      const providerIndex = PROVIDER_INDEX_BY_MODEL.get(id.toLowerCase())
      expect(providerIndex).toBeDefined()
      // A provider's models must form one contiguous run: once we leave a provider
      // we never return to it.
      if (providerIndex !== lastProviderIndex) {
        expect(seenProviders.has(providerIndex as number)).toBe(false)
        seenProviders.add(providerIndex as number)
        lastProviderIndex = providerIndex as number
      }
    }
  })

  it('sorts models within a provider newest-first by release date', () => {
    const ordered = orderModelIdsByReleaseDate(Object.keys(getBaseModelProviders()))
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1].toLowerCase()
      const curr = ordered[i].toLowerCase()
      if (PROVIDER_INDEX_BY_MODEL.get(prev) !== PROVIDER_INDEX_BY_MODEL.get(curr)) continue

      const prevTime = RELEASE_TIME_BY_MODEL.get(prev)
      const currTime = RELEASE_TIME_BY_MODEL.get(curr)
      // Dated models precede undated ones; among dated models, newer precedes older.
      if (prevTime == null) {
        expect(currTime).toBeNull()
      } else if (currTime != null) {
        expect(prevTime).toBeGreaterThanOrEqual(currTime)
      }
    }
  })

  it('preserves the cross-provider grouping order given in the input', () => {
    // Pick the first model of two different providers and feed the second provider
    // first; the helper must keep that provider's group ahead of the other.
    const byProvider = new Map<number, string[]>()
    for (const id of Object.keys(getBaseModelProviders())) {
      const providerIndex = PROVIDER_INDEX_BY_MODEL.get(id.toLowerCase()) as number
      const bucket = byProvider.get(providerIndex) ?? []
      bucket.push(id)
      byProvider.set(providerIndex, bucket)
    }
    const providerIndexes = [...byProvider.keys()]
    expect(providerIndexes.length).toBeGreaterThanOrEqual(2)
    const [firstProvider, secondProvider] = providerIndexes
    const fromFirst = byProvider.get(firstProvider) as string[]
    const fromSecond = byProvider.get(secondProvider) as string[]

    // Input order intentionally leads with the second provider.
    const input = [fromSecond[0], fromFirst[0]]
    const ordered = orderModelIdsByReleaseDate(input)
    expect(PROVIDER_INDEX_BY_MODEL.get(ordered[0].toLowerCase())).toBe(secondProvider)
    expect(PROVIDER_INDEX_BY_MODEL.get(ordered[1].toLowerCase())).toBe(firstProvider)
  })

  it('places unknown model IDs last, preserving their input order', () => {
    const known = Object.keys(getBaseModelProviders())[0]
    const ordered = orderModelIdsByReleaseDate(['mystery-a', known, 'mystery-b'])
    expect(ordered[0]).toBe(known)
    expect(ordered.slice(1)).toEqual(['mystery-a', 'mystery-b'])
  })

  it('does not add or drop any IDs', () => {
    const input = Object.keys(getBaseModelProviders())
    const ordered = orderModelIdsByReleaseDate(input)
    expect([...ordered].sort()).toEqual([...input].sort())
  })
})

describe('hosted models', () => {
  it('prices every hosted model, so platform-key inference is always billed', () => {
    const unpriced = getHostedModels().filter((model) => {
      const pricing = getModelPricing(model)
      // Evaluation models return a score, not generated text, so they bill input only.
      const billsOutput = !getModelCapabilities(model)?.evaluation
      return !(pricing && pricing.input > 0 && (pricing.output > 0 || !billsOutput))
    })
    expect(unpriced).toEqual([])
  })
})

describe('fireworks static catalog (the hosted catalog)', () => {
  const poolModels = ['fireworks/glm-5.3', 'fireworks/kimi-k3.1-pro', 'fireworks/kimi-k3']

  it('survives a dynamic model sync, which merges rather than replaces', () => {
    updateFireworksModels(['fireworks/accounts/acme/models/custom'])

    for (const model of poolModels) {
      expect(getHostedModels()).toContain(model)
      expect(getModelPricing(model)?.input).toBeGreaterThan(0)
    }
    expect(getProviderModels('fireworks')).toContain('fireworks/accounts/acme/models/custom')
  })

  it('does not duplicate a pool model the dynamic listing also returns', () => {
    updateFireworksModels(['fireworks/glm-5.2'])

    expect(getProviderModels('fireworks').filter((id) => id === 'fireworks/glm-5.2')).toHaveLength(
      1
    )
    expect(getModelPricing('fireworks/glm-5.2')?.input).toBeGreaterThan(0)
  })
})

describe.each([
  {
    provider: 'together',
    update: updateTogetherModels,
    catalogModel: 'together/moonshotai/Kimi-K3.1-Pro',
  },
  {
    provider: 'baseten',
    update: updateBasetenModels,
    catalogModel: 'baseten/moonshotai/Kimi-K3.1-Pro',
  },
] as const)('$provider static catalog (BYOK-only)', ({ provider, update, catalogModel }) => {
  it('keeps its priced entries across a dynamic sync and appends discovered ids once', () => {
    const originalModels = PROVIDER_DEFINITIONS[provider].models
    try {
      update([catalogModel.toLowerCase(), `${provider}/acme/custom`])

      const ids = getProviderModels(provider)
      expect(ids.filter((id) => id.toLowerCase() === catalogModel.toLowerCase())).toEqual([
        catalogModel,
      ])
      expect(ids).toContain(`${provider}/acme/custom`)
      expect(getModelPricing(catalogModel)?.input).toBeGreaterThan(0)
    } finally {
      PROVIDER_DEFINITIONS[provider].models = originalModels
    }
  })
})

describe('getStaticProviderModels', () => {
  it('retains public built-in models after private models are discovered', () => {
    const originalModels = PROVIDER_DEFINITIONS.fireworks.models
    const publicModels = getStaticProviderModels('fireworks')
    try {
      updateFireworksModels(['fireworks/private-test-model'])

      expect(publicModels.length).toBeGreaterThan(0)
      expect(getProviderModels('fireworks')).toContain('fireworks/private-test-model')
      expect(getStaticProviderModels('fireworks')).toEqual(publicModels)
    } finally {
      PROVIDER_DEFINITIONS.fireworks.models = originalModels
    }
  })

  it("excludes discovered names even when they match another provider's public model", () => {
    const originalModels = PROVIDER_DEFINITIONS.ollama.models
    try {
      updateOllamaModels(['private-local-model', 'fireworks/glm-5.2'])

      expect(getStaticProviderModels('ollama')).toEqual([])
    } finally {
      PROVIDER_DEFINITIONS.ollama.models = originalModels
    }
  })
})

describe('retired model successors', () => {
  it('names a callable successor from the same provider for every retired model', () => {
    const problems: string[] = []
    for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
      if (DYNAMIC_PROVIDERS.has(providerId)) continue
      const models = new Map(provider.models.map((model) => [model.id.toLowerCase(), model]))
      for (const model of provider.models) {
        if (model.sunset?.status !== 'deprecated') continue
        const successorId = model.sunset.replacedBy
        if (successorId === null) continue
        const successor = successorId ? models.get(successorId.toLowerCase()) : undefined
        if (!successor) {
          problems.push(`${model.id} -> ${successorId ?? 'nothing'} is not a ${providerId} model`)
        } else if (successor.sunset?.status === 'deprecated') {
          problems.push(`${model.id} -> ${successorId} is retired too`)
        } else if (getModelSuccessor(model.id) !== successorId) {
          problems.push(`${model.id} -> ${successorId} does not resolve`)
        }
      }
    }
    expect(problems).toEqual([])
  })
})

describe('isModelDeprecated', () => {
  it('returns true for a catalogued deprecated model (case-insensitive)', () => {
    const id = firstDeprecatedModelId()
    expect(id).toBeDefined()
    expect(isModelDeprecated(id!)).toBe(true)
    expect(isModelDeprecated(id!.toUpperCase())).toBe(true)
  })

  it('returns false for the default model of every provider', () => {
    for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
      if (provider.defaultModel) expect(isModelDeprecated(provider.defaultModel)).toBe(false)
    }
  })

  it('returns false for empty, unknown, and dynamic-provider ids', () => {
    expect(isModelDeprecated('')).toBe(false)
    expect(isModelDeprecated(undefined)).toBe(false)
    expect(isModelDeprecated(null)).toBe(false)
    expect(isModelDeprecated('not-a-real-model')).toBe(false)
    expect(isModelDeprecated('openrouter/some/model')).toBe(false)
  })
})

describe('Vercel AI Gateway tuning levels', () => {
  it.each([
    ['vercel-ai-gateway/google/gemini-3.6-flash', 'gemini-3.6-flash'],
    ['VERCEL-AI-GATEWAY/OpenAI/GPT-5-mini', 'gpt-5-mini'],
    ['vercel-ai-gateway/anthropic/claude-sonnet-4.6', 'claude-sonnet-4-6'],
    ['vercel-ai-gateway/anthropic/claude-opus-5.5-fast', 'claude-opus-5-5'],
    ['vercel-ai-gateway/spacexai/grok-4.7', 'grok-4.7'],
    ['vercel-ai-gateway/moonshotai/kimi-k3', 'kimi-k3'],
    ['vercel-ai-gateway/minimax/minimax-m3.1-flash', 'minimax/minimax-m3.1-flash'],
    ['vercel-ai-gateway/openai/gemini-3.6-flash', null],
    ['vercel-ai-gateway/xai/grok-4.7', null],
    ['vercel-ai-gateway/vertex/gemini-3.6-flash', null],
    ['vercel-ai-gateway/openrouter/anthropic/claude-sonnet-4.6', null],
    ['vercel-ai-gateway/constructor/x', null],
    ['vercel-ai-gateway/ollama/llama3', null],
    ['vercel-ai-gateway/google', null],
    ['gemini-3.6-flash', null],
  ])('maps %s to its catalogue model %s', (modelId, expected) => {
    expect(getGatewayCatalogModelId(modelId)).toBe(expected)
  })

  it("offers the upstream catalogue model's levels", () => {
    expect(getThinkingLevelsForModel('vercel-ai-gateway/google/gemini-3.6-flash')).toEqual(
      getThinkingLevelsForModel('gemini-3.6-flash')
    )
    expect(getReasoningEffortValuesForModel('vercel-ai-gateway/openai/gpt-5-mini')).toEqual(
      getReasoningEffortValuesForModel('gpt-5-mini')
    )
    expect(getThinkingLevelsForModel('vercel-ai-gateway/openai/gpt-4o')).toBeNull()
  })
})
