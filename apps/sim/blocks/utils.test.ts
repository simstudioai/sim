import { resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { oauthUtilsMock } from '@sim/testing/mocks/oauth-utils.mock'
import { providersUtilsMock } from '@sim/testing/mocks/providers-utils.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

afterAll(resetEnvFlagsMock)

const {
  mockGetHostedModels,
  mockGetProviderModels,
  mockGetProviderIcon,
  mockGetBaseModelProviders,
} = vi.hoisted(() => ({
  mockGetHostedModels: vi.fn(() => []),
  mockGetProviderModels: vi.fn(() => []),
  mockGetProviderIcon: vi.fn(() => null),
  mockGetBaseModelProviders: vi.fn(() => ({})),
}))

const { mockProviders } = vi.hoisted(() => ({
  mockProviders: {
    value: {
      base: { models: [] as string[], isLoading: false },
      ollama: { models: [] as string[], isLoading: false },
      vllm: { models: [] as string[], isLoading: false },
      litellm: { models: [] as string[], isLoading: false },
      openrouter: { models: [] as string[], isLoading: false },
      fireworks: { models: [] as string[], isLoading: false },
      'ollama-cloud': { models: [] as string[], isLoading: false },
      together: { models: [] as string[], isLoading: false },
      baseten: { models: [] as string[], isLoading: false },
      'vercel-ai-gateway': { models: [] as string[], isLoading: false },
    },
  },
}))

vi.mock('@/providers/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/providers/models')>()),
  getProviderFileAttachment: vi
    .fn()
    .mockReturnValue({ maxBytes: 10 * 1024 * 1024, strategy: 'inline' }),
  INLINE_ATTACHMENT_MAX_BYTES: 10 * 1024 * 1024,
  getHostedModels: mockGetHostedModels,
  getProviderModels: mockGetProviderModels,
  getProviderIcon: mockGetProviderIcon,
  getBaseModelProviders: mockGetBaseModelProviders,
  SIM_AUTO_MODEL_ID: 'sim-auto',
  isAutoModel: (model: string) => model.trim().toLowerCase() === 'sim-auto',
}))

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/stores/providers/store', () => ({
  useProvidersStore: {
    getState: () => ({
      get providers() {
        return mockProviders.value
      },
    }),
  },
}))

vi.mock('@/lib/oauth/utils', () => oauthUtilsMock)

import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { S3Icon } from '@/components/icons'
import { isSubBlockHidden } from '@/lib/workflows/subblocks/visibility'
import { EmbeddingsBlock } from '@/blocks/blocks/embeddings'
import type { BlockConfig } from '@/blocks/types'
import {
  getAgentModelOptions,
  getApiKeyCondition,
  getApiKeyRequiredCondition,
  getModelCapabilityCondition,
  getModelFieldDefaults,
  getModelOptions,
  getModelOptionsWithAuto,
  getProviderCredentialSubBlocks,
  getRouterModelOptions,
  getSelectedBedrockCredential,
  parseOptionalBooleanInput,
  parseOptionalJsonInput,
  parseOptionalNumberInput,
  requiresProviderFamilyCredentials,
  resolveModelProviderId,
  withSavedCredential,
} from '@/blocks/utils'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { getProviderFromModel } from '@/providers/utils'

const BASE_CLOUD_MODELS: Record<string, string> = {
  'gpt-4o': 'openai',
  'claude-sonnet-4-5': 'anthropic',
  'gemini-2.5-pro': 'google',
  'mistral-large-latest': 'mistral',
}

describe('requiresProviderFamilyCredentials', () => {
  beforeEach(() => {
    setEnvFlags({
      isHosted: false,
      isAzureConfigured: false,
      isOllamaConfigured: false,
      isBedrockDeploymentCredentialsEnabled: false,
    })
  })

  it('is true for Vertex, and for Bedrock until the deployment lends its AWS credentials', () => {
    expect(requiresProviderFamilyCredentials('vertex/gemini-2.5-pro')).toBe(true)
    expect(requiresProviderFamilyCredentials('bedrock/my-inference-profile')).toBe(true)
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })
    expect(requiresProviderFamilyCredentials('bedrock/my-inference-profile')).toBe(false)
  })

  it('is true for Azure only until the deployment configures it server-side', () => {
    expect(requiresProviderFamilyCredentials('azure/my-deployment')).toBe(true)
    expect(requiresProviderFamilyCredentials('azure-anthropic/my-deployment')).toBe(true)
    setEnvFlags({ isAzureConfigured: true })
    expect(requiresProviderFamilyCredentials('azure/my-deployment')).toBe(false)
  })
})

describe('Bedrock credential fields', () => {
  const BEDROCK_FIELDS = [
    'bedrockAuthMode',
    'bedrockCredential',
    'bedrockManualCredential',
    'bedrockAccessKeyId',
    'bedrockSecretKey',
    'bedrockRegion',
  ]

  const visibleBedrockFields = (
    values: Record<string, unknown>,
    subBlocks = getProviderCredentialSubBlocks({ bedrockSavedCredential: true })
  ) =>
    subBlocks
      .filter((subBlock) => BEDROCK_FIELDS.includes(subBlock.id))
      .filter((subBlock) => evaluateSubBlockCondition(subBlock.condition, values))
      .map((subBlock) => subBlock.id)

  it('keeps showing access keys, and no credential picker, on a block saved before auth modes', () => {
    expect(visibleBedrockFields({ model: 'bedrock/my-inference-profile' })).toEqual([
      'bedrockAuthMode',
      'bedrockAccessKeyId',
      'bedrockSecretKey',
      'bedrockRegion',
    ])
  })

  it('swaps the access keys for the AWS credential picker when a saved credential is chosen', () => {
    expect(
      visibleBedrockFields({ model: 'bedrock/my-inference-profile', bedrockAuthMode: 'credential' })
    ).toEqual(['bedrockAuthMode', 'bedrockCredential', 'bedrockManualCredential', 'bedrockRegion'])
  })

  it('shows no Bedrock field for a model of another provider', () => {
    expect(visibleBedrockFields({ model: 'gpt-4o', bedrockAuthMode: 'credential' })).toEqual([])
  })

  it('hides the access keys, on the Agent and Embeddings blocks, once the deployment lends its AWS credentials', () => {
    const embeddingsKeys = EmbeddingsBlock.subBlocks.filter((subBlock) =>
      ['bedrockAccessKeyId', 'bedrockSecretKey'].includes(subBlock.id)
    )
    const agentKeys = getProviderCredentialSubBlocks().filter((subBlock) =>
      ['bedrockAccessKeyId', 'bedrockSecretKey'].includes(subBlock.id)
    )
    const keyFields = [...agentKeys, ...embeddingsKeys]
    expect(keyFields).toHaveLength(4)

    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: false })
    expect(keyFields.filter((subBlock) => isSubBlockHidden(subBlock))).toEqual([])

    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })
    try {
      expect(keyFields.filter((subBlock) => !isSubBlockHidden(subBlock))).toEqual([])
      const ownKeys = { values: { bedrockAccessKeyId: 'AKIAOWN', bedrockSecretKey: '' } }
      expect(keyFields.filter((subBlock) => isSubBlockHidden(subBlock, ownKeys))).toEqual([])
    } finally {
      setEnvFlags({ isBedrockDeploymentCredentialsEnabled: false })
    }
  })

  it('hides the Azure endpoint and version once the server holds Azure credentials', () => {
    const azureFields = getProviderCredentialSubBlocks().filter((subBlock) =>
      ['azureEndpoint', 'azureApiVersion'].includes(subBlock.id)
    )
    expect(azureFields).toHaveLength(2)

    setEnvFlags({ isAzureConfigured: false })
    expect(azureFields.filter((subBlock) => isSubBlockHidden(subBlock))).toEqual([])

    setEnvFlags({ isAzureConfigured: true })
    try {
      expect(azureFields.filter((subBlock) => !isSubBlockHidden(subBlock))).toEqual([])
    } finally {
      setEnvFlags({ isAzureConfigured: false })
    }
  })

  it('offers no saved credential, and keeps the access keys, for a block that cannot forward one', () => {
    expect(
      visibleBedrockFields(
        { model: 'bedrock/my-inference-profile', bedrockAuthMode: 'credential' },
        getProviderCredentialSubBlocks()
      )
    ).toEqual(['bedrockAccessKeyId', 'bedrockSecretKey', 'bedrockRegion'])
  })
})

describe('getSelectedBedrockCredential', () => {
  it('returns the trimmed saved credential a block signs Bedrock calls with', () => {
    expect(
      getSelectedBedrockCredential({ bedrockAuthMode: 'credential', bedrockCredential: ' cred-1 ' })
    ).toBe('cred-1')
  })

  it('refuses a block set to a saved credential whose ID resolves blank', () => {
    expect(() =>
      getSelectedBedrockCredential({ bedrockAuthMode: 'credential', bedrockCredential: '' })
    ).toThrow('Select an AWS credential for Bedrock')
    expect(() => getSelectedBedrockCredential({ bedrockAuthMode: 'credential' })).toThrow(
      'Select an AWS credential for Bedrock'
    )
  })

  it('returns nothing for a block on access keys or saved before auth modes', () => {
    expect(
      getSelectedBedrockCredential({ bedrockAuthMode: 'access_keys', bedrockCredential: 'cred-1' })
    ).toBeUndefined()
    expect(getSelectedBedrockCredential({})).toBeUndefined()
  })

  it('signs with a credential exactly when the block shows and serializes the credential picker', () => {
    const picker = getProviderCredentialSubBlocks({ bedrockSavedCredential: true }).find(
      (subBlock) => subBlock.id === 'bedrockCredential'
    )
    const cases: Record<string, unknown>[] = [
      { bedrockCredential: 'cred-1' },
      { bedrockAuthMode: '', bedrockCredential: 'cred-1' },
      { bedrockAuthMode: 'access_keys', bedrockCredential: 'cred-1' },
      { bedrockAuthMode: 'credential', bedrockCredential: 'cred-1' },
    ]
    for (const values of cases) {
      const withModel = { model: 'bedrock/my-inference-profile', ...values }
      expect(getSelectedBedrockCredential(values) !== undefined, JSON.stringify(values)).toBe(
        evaluateSubBlockCondition(picker?.condition, withModel)
      )
    }
  })
})

describe('getApiKeyCondition / shouldRequireApiKeyForModel', () => {
  const evaluateCondition = (model: string): boolean => {
    const conditionFn = getApiKeyCondition()
    const condition = conditionFn({ model })
    if ('not' in condition && condition.not) return false
    if (condition.value === '__no_model_selected__') return false
    return true
  }

  beforeEach(() => {
    setEnvFlags({ isHosted: false, isAzureConfigured: false, isOllamaConfigured: false })
    mockProviders.value = {
      base: { models: [], isLoading: false },
      ollama: { models: [], isLoading: false },
      vllm: { models: [], isLoading: false },
      litellm: { models: [], isLoading: false },
      openrouter: { models: [], isLoading: false },
      fireworks: { models: [], isLoading: false },
      'ollama-cloud': { models: [], isLoading: false },
      together: { models: [], isLoading: false },
      baseten: { models: [], isLoading: false },
      'vercel-ai-gateway': { models: [], isLoading: false },
    }
    mockGetHostedModels.mockReturnValue([])
    mockGetProviderModels.mockReturnValue([])
    mockGetBaseModelProviders.mockReturnValue({})
  })

  describe('hosted models', () => {
    it('requires API key for non-hosted models on hosted platform', () => {
      setEnvFlags({ isHosted: true })
      mockGetHostedModels.mockReturnValue(['gpt-4o'])
      expect(evaluateCondition('claude-sonnet-4-5')).toBe(true)
    })
  })

  describe('Azure models', () => {
    it('does not require API key for azure/ models when Azure is configured', () => {
      setEnvFlags({ isAzureConfigured: true })
      expect(evaluateCondition('azure/gpt-4o')).toBe(false)
      expect(evaluateCondition('azure-openai/gpt-4o')).toBe(false)
      expect(evaluateCondition('azure-anthropic/claude-sonnet-4-5')).toBe(false)
    })

    it('requires API key for azure/ models when Azure is not configured', () => {
      setEnvFlags({ isAzureConfigured: false })
      expect(evaluateCondition('azure/gpt-4o')).toBe(true)
    })
  })

  describe('provider store lookup (client-side)', () => {
    it('requires the cloud key even when a local discovered name uses its namespace', () => {
      mockProviders.value.ollama.models = ['azure/MyDeployment', 'ollama-cloud/MyModel']
      expect(evaluateCondition('azure/MyDeployment')).toBe(true)
      expect(evaluateCondition('ollama-cloud/MyModel')).toBe(true)
    })

    it('does not require an API key for an undiscovered namespaced Ollama model', () => {
      expect(evaluateCondition('OLLAMA/Org/CustomModel')).toBe(false)
    })
  })

  describe('Ollama — OLLAMA_URL env var (server-safe)', () => {
    it('does not require API key for Ollama models that match cloud provider regex patterns', () => {
      setEnvFlags({ isOllamaConfigured: true })
      expect(evaluateCondition('mistral:latest')).toBe(false)
      expect(evaluateCondition('mistral')).toBe(false)
      expect(evaluateCondition('mistral-nemo')).toBe(false)
      expect(evaluateCondition('gpt2')).toBe(false)
    })

    it('requires API key for known cloud models even when OLLAMA_URL is set', () => {
      setEnvFlags({ isOllamaConfigured: true })
      mockGetBaseModelProviders.mockReturnValue(BASE_CLOUD_MODELS)
      expect(evaluateCondition('gpt-4o')).toBe(true)
      expect(evaluateCondition('claude-sonnet-4-5')).toBe(true)
      expect(evaluateCondition('gemini-2.5-pro')).toBe(true)
      expect(evaluateCondition('mistral-large-latest')).toBe(true)
    })
  })

  describe('self-hosted without OLLAMA_URL', () => {
    it('requires API key for any model (Ollama models cannot appear without OLLAMA_URL)', () => {
      setEnvFlags({ isHosted: false, isOllamaConfigured: false })
      expect(evaluateCondition('llama3:latest')).toBe(true)
      expect(evaluateCondition('mistral:latest')).toBe(true)
      expect(evaluateCondition('gpt-4o')).toBe(true)
    })
  })
})

describe('parseOptionalJsonInput', () => {
  it('throws a helpful error for invalid JSON', () => {
    expect(() => parseOptionalJsonInput('{', 'payload')).toThrow(/Invalid JSON for payload/)
  })
})

describe('parseOptionalNumberInput', () => {
  it('validates integer-only values', () => {
    expect(parseOptionalNumberInput('42', 'limit', { integer: true })).toBe(42)
    expect(() => parseOptionalNumberInput('1.5', 'limit', { integer: true })).toThrow(
      /expected an integer/i
    )
  })

  it('validates min and max bounds', () => {
    expect(parseOptionalNumberInput('10', 'limit', { min: 1, max: 20 })).toBe(10)
    expect(() => parseOptionalNumberInput('0', 'limit', { min: 1 })).toThrow(
      /limit must be at least 1/i
    )
    expect(() => parseOptionalNumberInput('21', 'limit', { max: 20 })).toThrow(
      /limit must be at most 20/i
    )
  })
})

describe('parseOptionalBooleanInput', () => {
  it('supports trimmed and case-insensitive string values', () => {
    expect(parseOptionalBooleanInput('true')).toBe(true)
    expect(parseOptionalBooleanInput(' TRUE ')).toBe(true)
    expect(parseOptionalBooleanInput('1')).toBe(true)
    expect(parseOptionalBooleanInput('false')).toBe(false)
    expect(parseOptionalBooleanInput(' False ')).toBe(false)
    expect(parseOptionalBooleanInput('0')).toBe(false)
  })

  it('returns undefined for unrecognized string values', () => {
    expect(parseOptionalBooleanInput('yes')).toBeUndefined()
    expect(parseOptionalBooleanInput('no')).toBeUndefined()
  })
})

describe('model options', () => {
  const ids = (options: { id: string }[]) => options.map(({ id }) => id)

  const empty = { models: [] as string[], isLoading: false }
  const originalProviders = mockProviders.value

  beforeEach(() => {
    mockProviders.value = {
      base: { models: ['gpt-4o'], isLoading: false },
      ollama: empty,
      'ollama-cloud': empty,
      vllm: empty,
      litellm: empty,
      openrouter: empty,
      fireworks: empty,
      together: empty,
      baseten: empty,
      'vercel-ai-gateway': empty,
    }
  })

  afterEach(() => {
    mockProviders.value = originalProviders
    setEnvFlags({ isHosted: false })
  })

  it('offers Auto on hosted Sim only to blocks that resolve it through the model router', () => {
    setEnvFlags({ isHosted: true })

    expect(ids(getModelOptions())).toEqual(['gpt-4o'])
    expect(ids(getModelOptionsWithAuto())).toEqual(['sim-auto', 'gpt-4o'])
    expect(ids(getAgentModelOptions())).toEqual(['sim-auto', 'gpt-4o'])
  })

  it('lists evaluation models after every chat model, whichever source lists them first', () => {
    mockProviders.value.base.models = ['jev-latest', 'gpt-4o']
    mockProviders.value.ollama = { models: ['llama3.1:8b'], isLoading: false }
    for (const options of [getAgentModelOptions(), getRouterModelOptions()]) {
      expect(ids(options)).toEqual(['gpt-4o', 'llama3.1:8b', 'jev-latest'])
    }
    expect(ids(getModelOptionsWithAuto())).toEqual(['gpt-4o', 'llama3.1:8b'])
  })

  it('never offers Auto on self-hosted Sim', () => {
    expect(ids(getModelOptionsWithAuto())).toEqual(['gpt-4o'])
    expect(ids(getAgentModelOptions())).toEqual(['gpt-4o'])
  })
})

describe('getModelFieldDefaults', () => {
  const agentModel = {
    id: 'model',
    options: getAgentModelOptions,
    defaultValue: DEFAULT_BLOCK_MODEL,
  }
  afterEach(() => setEnvFlags({ isHosted: false }))

  it('starts a field that offers Auto on Auto on hosted Sim, then its declared default', () => {
    setEnvFlags({ isHosted: true })
    expect(getModelFieldDefaults(agentModel)).toEqual(['sim-auto', DEFAULT_BLOCK_MODEL])
    expect(getModelFieldDefaults({ ...agentModel, options: getModelOptionsWithAuto })).toEqual([
      'sim-auto',
      DEFAULT_BLOCK_MODEL,
    ])
  })

  it('keeps the declared default on self-hosted Sim and where the field offers no Auto', () => {
    setEnvFlags({ isHosted: false })
    expect(getModelFieldDefaults(agentModel)).toEqual([DEFAULT_BLOCK_MODEL])
    setEnvFlags({ isHosted: true })
    expect(getModelFieldDefaults({ ...agentModel, options: getModelOptions })).toEqual([
      DEFAULT_BLOCK_MODEL,
    ])
  })

  it("starts a field declaring the built-in default on the deployment's DEFAULT_MODEL", () => {
    setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
    try {
      expect(getModelFieldDefaults(agentModel)).toEqual(['bedrock/anthropic.claude-sonnet-5-5'])
      expect(getModelFieldDefaults({ ...agentModel, defaultValue: 'gpt-4o' })).toEqual(['gpt-4o'])
    } finally {
      resetEnvMock()
    }
  })
})

describe('resolveModelProviderId', () => {
  const resolver = vi.mocked(getProviderFromModel)

  beforeEach(() => {
    resolver.mockReset()
    resolver.mockImplementation(((model: string) => {
      if (model === DEFAULT_BLOCK_MODEL) return 'anthropic'
      throw new Error(`No provider found for model: ${model}`)
    }) as unknown as typeof getProviderFromModel)
  })

  it('uses the default block model when the model is unset or still an unresolved reference', () => {
    expect(resolveModelProviderId('openrouter/<variable.vllm>')).toBe('anthropic')
    expect(resolveModelProviderId(undefined)).toBe('anthropic')
  })

  it("answers an unset model with the deployment's DEFAULT_MODEL provider", () => {
    resolver.mockImplementation(((model: string) =>
      model === 'bedrock/anthropic.claude-sonnet-5-5'
        ? 'bedrock'
        : 'anthropic') as unknown as typeof getProviderFromModel)
    setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
    try {
      expect(resolveModelProviderId(undefined)).toBe('bedrock')
    } finally {
      resetEnvMock()
    }
  })

  it('never throws when the resolver rejects the model', () => {
    expect(() => resolveModelProviderId('totally-unknown-model')).not.toThrow()
    expect(resolveModelProviderId('totally-unknown-model')).toBe('openai')
  })
})

describe('withSavedCredential', () => {
  const picker = {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'aws',
    title: 'AWS Credential',
  } as const
  const legacy: BlockConfig = {
    type: 'example',
    name: 'Example',
    description: '',
    category: 'tools',
    bgColor: '#000',
    icon: S3Icon,
    subBlocks: [
      { id: 'operation', title: 'Operation', type: 'dropdown', options: [] },
      { id: 'accessKeyId', title: 'Access Key ID', type: 'short-input', required: true },
      { id: 'secretAccessKey', title: 'Secret', type: 'short-input', required: true },
      { id: 'accessKeyId', title: 'Webhook key', type: 'short-input', mode: 'trigger' },
      {
        id: 'triggerPicker',
        title: 'Trigger picker',
        type: 'short-input',
        mode: 'trigger',
        dependsOn: ['accessKeyId'],
      },
    ],
    tools: { access: [] },
    inputs: { accessKeyId: { type: 'string' }, secretAccessKey: { type: 'string' } },
    outputs: {},
  }

  it('places the picker right under the operation picker, ahead of the other fields', () => {
    const { subBlocks } = withSavedCredential(
      {
        ...legacy,
        subBlocks: [
          { id: 'operation', title: 'Operation', type: 'dropdown', options: [] },
          { id: 'bucket', title: 'Bucket', type: 'short-input' },
          { id: 'accessKeyId', title: 'Access Key ID', type: 'short-input', required: true },
          { id: 'secretAccessKey', title: 'Secret', type: 'short-input', required: true },
        ],
      },
      picker
    )

    expect(subBlocks.map((subBlock) => subBlock.id)).toEqual([
      'operation',
      'credential',
      'manualCredential',
      'bucket',
    ])
  })

  it('keeps trigger fields that share a replaced secret id, untouched', () => {
    const { subBlocks } = withSavedCredential(legacy, picker)
    const triggerFields = legacy.subBlocks.filter((subBlock) => subBlock.mode === 'trigger')

    for (const field of triggerFields) expect(subBlocks).toContain(field)
    expect(
      subBlocks.filter((subBlock) => subBlock.mode !== 'trigger').map((subBlock) => subBlock.id)
    ).toEqual(['operation', 'credential', 'manualCredential'])
  })

  it('refuses a selector that authenticates with a replaced secret but has no twin', () => {
    const withSelector: BlockConfig = {
      ...legacy,
      subBlocks: [
        ...legacy.subBlocks,
        {
          id: 'logGroup',
          title: 'Log group',
          type: 'file-selector',
          selectorKey: 'cloudwatch.logGroups',
          dependsOn: ['accessKeyId'],
        },
      ],
    }

    expect(() => withSavedCredential(withSelector, picker)).toThrow(/saved-credential twin/)
  })

  it('points fields that depended on a secret at the credential, keeping their other dependencies', () => {
    const withDependents: BlockConfig = {
      ...legacy,
      subBlocks: [
        ...legacy.subBlocks,
        { id: 'region', title: 'Region', type: 'short-input' },
        {
          id: 'logGroup',
          title: 'Log group',
          type: 'file-selector',
          selectorKey: 'cloudwatch.logGroups',
          dependsOn: ['accessKeyId', 'secretAccessKey', 'region'],
        },
        {
          id: 'bucket',
          title: 'Bucket',
          type: 'short-input',
          dependsOn: { all: ['secretAccessKey'], any: ['region'] },
        },
      ],
    }

    const { subBlocks } = withSavedCredential(withDependents, picker, {
      selectorKeys: { 'cloudwatch.logGroups': 'cloudwatch.savedLogGroups' },
    })
    const byId = new Map(subBlocks.map((subBlock) => [subBlock.id, subBlock]))

    expect(byId.get('logGroup')).toMatchObject({
      selectorKey: 'cloudwatch.savedLogGroups',
      dependsOn: ['credential', 'region'],
    })
    expect(byId.get('bucket')?.dependsOn).toEqual({ all: ['credential'], any: ['region'] })
  })

  it('shows and requires the picker exactly where the replaced secret was', () => {
    const conditional: BlockConfig = {
      ...legacy,
      subBlocks: legacy.subBlocks.map((subBlock) =>
        ['accessKeyId', 'secretAccessKey'].includes(subBlock.id) && subBlock.mode !== 'trigger'
          ? {
              ...subBlock,
              condition: { field: 'operation', value: 'unsigned', not: true },
              required: { field: 'operation', value: 'unsigned', not: true },
            }
          : subBlock
      ),
    }

    const { subBlocks } = withSavedCredential(conditional, picker)
    const credential = subBlocks.find((subBlock) => subBlock.id === 'credential')

    expect(credential?.condition).toEqual({ field: 'operation', value: 'unsigned', not: true })
    expect(credential?.required).toEqual({ field: 'operation', value: 'unsigned', not: true })
  })

  it('refuses replaced secrets that show or require differently', () => {
    const mismatched: BlockConfig = {
      ...legacy,
      subBlocks: legacy.subBlocks.map((subBlock) =>
        subBlock.id === 'secretAccessKey' ? { ...subBlock, required: false } : subBlock
      ),
    }

    expect(() => withSavedCredential(mismatched, picker)).toThrow(/show or require differently/)
  })

  it('accepts replaced fields that differ only in what the successor states itself', () => {
    const optionalHost: BlockConfig = {
      ...legacy,
      subBlocks: legacy.subBlocks.map((subBlock) =>
        subBlock.id === 'secretAccessKey' ? { ...subBlock, required: false } : subBlock
      ),
    }

    const { subBlocks } = withSavedCredential(optionalHost, picker, { required: true })

    expect(subBlocks.find((subBlock) => subBlock.id === 'credential')?.required).toBe(true)
  })

  it('shows the picker in every operation when the successor says so, over secrets shown differently', () => {
    const partlyConditional: BlockConfig = {
      ...legacy,
      subBlocks: legacy.subBlocks.map((subBlock) =>
        subBlock.id === 'accessKeyId' && subBlock.mode !== 'trigger'
          ? { ...subBlock, condition: { field: 'operation', value: 'read' } }
          : subBlock
      ),
    }

    expect(() => withSavedCredential(partlyConditional, picker)).toThrow(
      /show or require differently/
    )
    const { subBlocks } = withSavedCredential(partlyConditional, picker, { condition: null })
    const credential = subBlocks.find((subBlock) => subBlock.id === 'credential')

    expect(credential).not.toHaveProperty('condition')
    expect(credential?.required).toBe(true)
  })

  it('refuses options that would silently do nothing', () => {
    expect(() =>
      withSavedCredential(legacy, picker, {
        selectorKeys: { 'cloudwatch.logGroups': 'cloudwatch.savedLogGroups' },
      })
    ).toThrow(/unused selector twins/)
    expect(() => withSavedCredential(legacy, picker, { params: () => ({}) })).toThrow(
      /no tool params builder/
    )
  })
})

describe('getApiKeyRequiredCondition', () => {
  const resolver = vi.mocked(getProviderFromModel)
  const isRequired = (model: string): boolean => {
    const condition = getApiKeyRequiredCondition()({ model })
    return evaluateSubBlockCondition(condition, { model })
  }

  beforeEach(() => {
    resolver.mockReset()
    resolver.mockImplementation(((model: string) =>
      model.includes('/')
        ? model.split('/')[0]
        : 'anthropic') as unknown as typeof getProviderFromModel)
    mockGetHostedModels.mockReturnValue([])
  })

  afterEach(() => {
    resolver.mockReset()
    resolver.mockReturnValue('openai')
  })

  it('leaves the key optional on hosted Sim for every provider that runs on the workspace key', () => {
    setEnvFlags({ isHosted: true })
    expect(isRequired('vercel-ai-gateway/google/gemini-3.6-flash')).toBe(false)
    expect(isRequired('together/meta-llama/Llama-3.3-70B-Instruct-Turbo')).toBe(false)
    expect(isRequired('baseten/deepseek-ai/DeepSeek-V3.1')).toBe(false)
    expect(
      getApiKeyCondition()({ model: 'vercel-ai-gateway/google/gemini-3.6-flash' })
    ).not.toHaveProperty('not', true)
  })

  it('still requires the key for a BYOK-only provider on self-hosted Sim', () => {
    setEnvFlags({ isHosted: false })
    expect(isRequired('vercel-ai-gateway/google/gemini-3.6-flash')).toBe(true)
  })

  it('decides self-hosted without reading values, so the SDK catalog can project it', () => {
    setEnvFlags({ isHosted: false })
    const values = new Proxy(
      {},
      {
        get: () => {
          throw new Error('read a value')
        },
      }
    )
    const condition = getApiKeyRequiredCondition()(values)
    expect(evaluateSubBlockCondition(condition, { model: 'openrouter/any' })).toBe(true)
  })

  it('reads the provider from the namespace when the model is a reference under it', () => {
    setEnvFlags({ isHosted: true })
    expect(isRequired('vercel-ai-gateway/<start.model>')).toBe(false)
    expect(isRequired('<start.model>')).toBe(true)
  })

  it('still requires the key on hosted Sim for a provider that reads BYOK only for hosted models', () => {
    setEnvFlags({ isHosted: true })
    expect(isRequired('claude-sonnet-4-5')).toBe(true)
  })
})

describe('getModelCapabilityCondition gateway models', () => {
  const capable = ['gemini-3.6-flash']
  const shows = (model: string, gatewayModels: boolean): boolean => {
    const condition = getModelCapabilityCondition(capable, { gatewayModels })({ model })
    return evaluateSubBlockCondition(condition, { model })
  }

  it("shows the field when the gateway model's upstream catalogue model has it", () => {
    expect(shows('vercel-ai-gateway/google/gemini-3.6-flash', true)).toBe(true)
    expect(shows('gemini-3.6-flash', true)).toBe(true)
  })

  it('hides the field for an upstream the catalogue lacks, or without the option', () => {
    expect(shows('vercel-ai-gateway/meta/llama-4-scout', true)).toBe(false)
    expect(shows('vercel-ai-gateway/google/gemini-3.6-flash', false)).toBe(false)
  })
})
