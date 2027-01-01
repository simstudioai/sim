import { dbChainMockFns, hasMockCondition, resetDbChainMock, schemaMock } from '@sim/testing'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import {
  providersModelsMock,
  providersModelsMockFns,
} from '@sim/testing/mocks/providers-models.mock'
import { providersUtilsMock } from '@sim/testing/mocks/providers-utils.mock'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockIsOrganizationBYOKEntitled } = vi.hoisted(() => ({
  mockIsOrganizationBYOKEntitled: vi.fn(),
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/api-key/byok-entitlement', () => ({
  isOrganizationBYOKEntitledCached: mockIsOrganizationBYOKEntitled,
}))

vi.mock('@/lib/core/config/api-keys', () => ({
  getRotatingApiKey: mockGetRotatingApiKey,
  hasRotatingApiKey: mockHasRotatingApiKey,
}))

const { mockGetRotatingApiKey, mockHasRotatingApiKey } = vi.hoisted(() => ({
  mockGetRotatingApiKey: vi.fn(),
  mockHasRotatingApiKey: vi.fn((_pool: string) => true),
}))

const { mockMayUseHostedKey } = vi.hoisted(() => ({
  mockMayUseHostedKey: vi.fn(async () => true),
}))

vi.mock('@/lib/billing/core/hosted-key-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/hosted-key-access')>()),
  mayUseHostedKey: mockMayUseHostedKey,
}))

vi.mock('@/providers/models', () => providersModelsMock)

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/stores/providers/store', () => ({
  useProvidersStore: { getState: vi.fn() },
}))

import {
  getApiKeyWithBYOK,
  getBYOKKey,
  hasHostedModelKey,
  MissingApiKeyError,
} from '@/lib/api-key/byok'
import { useProvidersStore } from '@/stores/providers/store'

const mockDecryptSecret = encryptionMockFns.mockDecryptSecret
const { mockGetHostedModels, mockIsBYOKOnlyModel } = providersModelsMockFns

setEnvFlags({ isHosted: true })
setEnv({
  AZURE_OPENAI_API_KEY: undefined,
  AZURE_ANTHROPIC_API_KEY: undefined,
  VLLM_API_KEY: undefined,
  LITELLM_API_KEY: undefined,
  FIREWORKS_API_KEY: undefined,
  TOGETHER_API_KEY: undefined,
  BASETEN_API_KEY: undefined,
})

/**
 * Rotation counters persist for the process lifetime, so each test uses
 * unique workspace and organization ids to start from fresh cursors.
 */
let testIndex = 0
const uniqueWorkspaceId = () => `workspace-${++testIndex}`
const uniqueOrganizationId = () => `organization-${++testIndex}`

const storedKey = (id: string) => ({ id, encryptedApiKey: `encrypted-${id}` })
const storedOrganizationKey = (organizationId: string, id: string) => ({
  organizationId,
  ...storedKey(id),
})

afterAll(() => {
  resetDbChainMock()
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('getBYOKKey', () => {
  beforeEach(() => {
    resetDbChainMock()
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
    mockIsOrganizationBYOKEntitled.mockResolvedValue(true)
  })

  it('round-robins across multiple keys in creation order', async () => {
    const workspaceId = uniqueWorkspaceId()
    dbChainMockFns.orderBy.mockResolvedValue([
      storedKey('key-1'),
      storedKey('key-2'),
      storedKey('key-3'),
    ])

    const apiKeys = []
    for (let call = 0; call < 4; call++) {
      const result = await getBYOKKey(workspaceId, 'openai')
      apiKeys.push(result?.apiKey)
    }

    expect(apiKeys).toEqual([
      'decrypted-key-1',
      'decrypted-key-2',
      'decrypted-key-3',
      'decrypted-key-1',
    ])
  })

  it('skips a key that fails to decrypt and returns the next one', async () => {
    const workspaceId = uniqueWorkspaceId()
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('key-1'), storedKey('key-2')])
    mockDecryptSecret.mockImplementation(async (encrypted: string) => {
      if (encrypted === 'encrypted-key-1') {
        throw new Error('corrupt ciphertext')
      }
      return { decrypted: encrypted.replace('encrypted-', 'decrypted-') }
    })

    expect(await getBYOKKey(workspaceId, 'openai')).toEqual({
      apiKey: 'decrypted-key-2',
      isBYOK: true,
      scope: 'workspace',
    })
  })

  it('inherits an entitled organization key only after the workspace provider pool is absent', async () => {
    const workspaceId = uniqueWorkspaceId()
    const organizationId = uniqueOrganizationId()
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(organizationId, 'org-key-1')])

    await expect(getBYOKKey(workspaceId, 'openai')).resolves.toEqual({
      apiKey: 'decrypted-org-key-1',
      isBYOK: true,
      scope: 'organization',
    })

    expect(dbChainMockFns.innerJoin).toHaveBeenCalledWith(
      schemaMock.organizationBYOKKeys,
      expect.anything()
    )
    expect(mockIsOrganizationBYOKEntitled).toHaveBeenCalledWith(organizationId)
    expect(mockIsOrganizationBYOKEntitled.mock.invocationCallOrder[0]).toBeLessThan(
      mockDecryptSecret.mock.invocationCallOrder[0]
    )

    const outerWhere = dbChainMockFns.where.mock.calls.at(-1)?.[0]
    expect(
      hasMockCondition(
        outerWhere,
        (node) =>
          node.type === 'eq' && node.left === schemaMock.workspace.id && node.right === workspaceId
      )
    ).toBe(true)
    expect(
      hasMockCondition(
        outerWhere,
        (node) =>
          node.type === 'eq' &&
          node.left === schemaMock.organizationBYOKKeys.providerId &&
          node.right === 'openai'
      )
    ).toBe(true)
    expect(hasMockCondition(outerWhere, (node) => node.type === 'notExists')).toBe(true)
  })

  it('uses a nonempty workspace pool exclusively without querying organization keys', async () => {
    const workspaceId = uniqueWorkspaceId()
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('workspace-key')])

    await expect(getBYOKKey(workspaceId, 'openai')).resolves.toEqual({
      apiKey: 'decrypted-workspace-key',
      isBYOK: true,
      scope: 'workspace',
    })

    expect(dbChainMockFns.orderBy).toHaveBeenCalledTimes(1)
    expect(dbChainMockFns.innerJoin).not.toHaveBeenCalled()
    expect(mockIsOrganizationBYOKEntitled).not.toHaveBeenCalled()
  })

  it('does not decrypt an organization key when entitlement is denied', async () => {
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(uniqueOrganizationId(), 'org-key')])
    mockIsOrganizationBYOKEntitled.mockResolvedValueOnce(false)
    await expect(getBYOKKey(uniqueWorkspaceId(), 'openai')).resolves.toBeNull()
    expect(mockDecryptSecret).not.toHaveBeenCalled()
  })

  it('propagates an unknown entitlement instead of treating it as denied', async () => {
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(uniqueOrganizationId(), 'org-key')])
    mockIsOrganizationBYOKEntitled.mockRejectedValueOnce(new Error('entitlement unavailable'))
    await expect(getBYOKKey(uniqueWorkspaceId(), 'openai')).rejects.toThrow()
    expect(mockDecryptSecret).not.toHaveBeenCalled()
  })

  it("uses an organization's own entitled pool for work that belongs to no workspace", async () => {
    const organizationId = uniqueOrganizationId()
    dbChainMockFns.orderBy.mockResolvedValue([storedOrganizationKey(organizationId, 'org-key')])

    await expect(getBYOKKey({ organizationId }, 'openai')).resolves.toEqual({
      apiKey: 'decrypted-org-key',
      isBYOK: true,
      scope: 'organization',
    })
    expect(mockIsOrganizationBYOKEntitled).toHaveBeenCalledWith(organizationId)
    expect(
      hasMockCondition(
        dbChainMockFns.where.mock.calls.at(-1)?.[0],
        (node) =>
          node.type === 'eq' &&
          node.left === schemaMock.organizationBYOKKeys.organizationId &&
          node.right === organizationId
      )
    ).toBe(true)

    mockIsOrganizationBYOKEntitled.mockResolvedValueOnce(false)
    mockDecryptSecret.mockClear()
    await expect(getBYOKKey({ organizationId }, 'openai')).resolves.toBeNull()
    expect(mockDecryptSecret).not.toHaveBeenCalled()
  })

  it('shares organization rotation across member workspaces', async () => {
    const organizationId = uniqueOrganizationId()
    const organizationPool = [
      storedOrganizationKey(organizationId, 'org-key-1'),
      storedOrganizationKey(organizationId, 'org-key-2'),
    ]
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(organizationPool)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(organizationPool)

    await expect(getBYOKKey(uniqueWorkspaceId(), 'openai')).resolves.toEqual({
      apiKey: 'decrypted-org-key-1',
      isBYOK: true,
      scope: 'organization',
    })
    await expect(getBYOKKey(uniqueWorkspaceId(), 'openai')).resolves.toEqual({
      apiKey: 'decrypted-org-key-2',
      isBYOK: true,
      scope: 'organization',
    })
  })
})

describe('hasHostedModelKey', () => {
  const HOSTED_MODEL = 'fireworks/glm-5.3'

  beforeEach(() => {
    resetDbChainMock()
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
    mockIsOrganizationBYOKEntitled.mockResolvedValue(true)
    mockGetHostedModels.mockReturnValue([HOSTED_MODEL])
    mockMayUseHostedKey.mockResolvedValue(true)
    mockHasRotatingApiKey.mockReturnValue(true)
  })
  afterEach(() => setEnvFlags({ isHosted: true }))

  it("answers from the payer's hosted-key access without a BYOK lookup", async () => {
    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, uniqueWorkspaceId())).resolves.toBe(
      true
    )
    expect(dbChainMockFns.orderBy).not.toHaveBeenCalled()
  })

  it("finds a refused payer's BYOK key without decrypting it or advancing its rotation", async () => {
    mockMayUseHostedKey.mockResolvedValue(false)
    const workspaceId = uniqueWorkspaceId()
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('key-1'), storedKey('key-2')])

    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, workspaceId)).resolves.toBe(true)

    expect(mockDecryptSecret).not.toHaveBeenCalled()
    await expect(getBYOKKey(workspaceId, 'fireworks')).resolves.toMatchObject({
      apiKey: 'decrypted-key-1',
    })
  })

  it("follows the organization pool's entitlement like getBYOKKey", async () => {
    mockMayUseHostedKey.mockResolvedValue(false)
    const organizationId = uniqueOrganizationId()
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(organizationId, 'org-key')])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(organizationId, 'org-key')])
    mockIsOrganizationBYOKEntitled.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, uniqueWorkspaceId())).resolves.toBe(
      true
    )
    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, uniqueWorkspaceId())).resolves.toBe(
      false
    )
  })

  it("falls through to BYOK when the platform holds no key for the provider's pool", async () => {
    mockHasRotatingApiKey.mockImplementation((pool: string) => pool !== 'fireworks')
    const workspaceId = uniqueWorkspaceId()
    dbChainMockFns.orderBy.mockResolvedValueOnce([]).mockResolvedValueOnce([])
    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, workspaceId)).resolves.toBe(false)
    dbChainMockFns.orderBy.mockResolvedValueOnce([storedKey('key-1')])
    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, workspaceId)).resolves.toBe(true)
  })

  it('checks Google models against the gemini key pool, as the provider call does', async () => {
    mockGetHostedModels.mockReturnValue(['gemini-3.8-flash'])
    await hasHostedModelKey('google', 'gemini-3.8-flash', uniqueWorkspaceId())
    expect(mockHasRotatingApiKey).toHaveBeenCalledWith('gemini')
  })

  it('refuses a model outside the hosted catalog and self-hosted Sim', async () => {
    const workspaceId = uniqueWorkspaceId()
    await expect(hasHostedModelKey('fireworks', 'fireworks/custom', workspaceId)).resolves.toBe(
      false
    )
    setEnvFlags({ isHosted: false })
    await expect(hasHostedModelKey('fireworks', HOSTED_MODEL, workspaceId)).resolves.toBe(false)
    expect(mockMayUseHostedKey).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK provider classification', () => {
  const dynamicProviders = [
    'ollama',
    'vllm',
    'litellm',
    'fireworks',
    'together',
    'baseten',
    'ollama-cloud',
    'vercel-ai-gateway',
  ] as const

  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    setEnv({
      AZURE_OPENAI_API_KEY: 'azure-env-key',
      AZURE_ANTHROPIC_API_KEY: 'azure-anthropic-env-key',
      VLLM_API_KEY: 'vllm-env-key',
    })
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('other-provider-key')])
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
  })

  it.each([['vertex', 'vertex/CustomDeployment', 'vertex-access-token']])(
    'retains caller credentials for %s despite a local model name collision',
    async (provider, model, apiKey) => {
      vi.mocked(useProvidersStore.getState).mockReturnValue({
        providers: Object.fromEntries(dynamicProviders.map((name) => [name, { models: [model] }])),
      } as ReturnType<typeof useProvidersStore.getState>)

      expect(await getApiKeyWithBYOK(provider, model, uniqueWorkspaceId(), apiKey)).toEqual({
        apiKey,
        isBYOK: false,
        source: 'caller',
      })
      expect(dbChainMockFns.where).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['ollama', undefined, 'empty', 'deployment'],
    ['vllm', undefined, '', 'deployment'],
    ['vllm', 'caller-key', 'caller-key', 'caller'],
    ['azure-openai', undefined, '', 'deployment'],
    ['azure-anthropic', undefined, '', 'deployment'],
  ])(
    'resolves %s auth for a custom unprefixed model (caller key %s)',
    async (provider, callerKey, apiKey, source) => {
      expect(
        await getApiKeyWithBYOK(provider, 'MyCustomModel', uniqueWorkspaceId(), callerKey)
      ).toEqual({
        apiKey,
        isBYOK: false,
        source,
      })
      expect(dbChainMockFns.where).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['the author on hosted Sim, which never lends its AWS account', true, 'caller'],
    ['the deployment where self-hosted may lend its own', false, 'deployment'],
  ])('attributes Bedrock credentials to %s', async (_, hosted, source) => {
    setEnvFlags({ isHosted: hosted })
    expect(
      await getApiKeyWithBYOK('bedrock', 'BEDROCK/MyInferenceProfile', uniqueWorkspaceId())
    ).toEqual({
      apiKey: providersUtilsMock.PROVIDER_PLACEHOLDER_KEY,
      isBYOK: false,
      source,
    })
    expect(dbChainMockFns.where).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK for TypeSafe', () => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    mockGetHostedModels.mockReturnValue(['jev-latest', 'jev-1.13.0', 'jev-preview'])
    mockGetRotatingApiKey.mockReturnValue('hosted-typesafe-key')
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
    mockIsOrganizationBYOKEntitled.mockResolvedValue(true)
  })

  it.each(['jev-latest'])('resolves the platform pool when %s has no BYOK key', async (model) => {
    await expect(getApiKeyWithBYOK('typesafe', model, uniqueWorkspaceId())).resolves.toEqual({
      apiKey: 'hosted-typesafe-key',
      isBYOK: false,
      source: 'hosted',
    })
    expect(mockGetRotatingApiKey).toHaveBeenCalledWith('typesafe')
  })

  it('inherits an entitled organization pool before using hosted credits', async () => {
    dbChainMockFns.orderBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([storedOrganizationKey(uniqueOrganizationId(), 'organization-key')])
    await expect(getApiKeyWithBYOK('typesafe', 'jev-latest', uniqueWorkspaceId())).resolves.toEqual(
      {
        apiKey: 'decrypted-organization-key',
        isBYOK: true,
        source: 'workspace',
        scope: 'organization',
      }
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it('rejects missing hosted credentials instead of making an unauthenticated request', async () => {
    mockGetRotatingApiKey.mockImplementation(() => {
      throw new Error('No configured key')
    })
    await expect(getApiKeyWithBYOK('typesafe', 'jev-latest', uniqueWorkspaceId())).rejects.toThrow(
      'No API key available for typesafe jev-latest'
    )
  })

  it('never gives the hosted key to an unlisted model', async () => {
    await expect(getApiKeyWithBYOK('typesafe', 'jev-custom', uniqueWorkspaceId())).rejects.toThrow(
      'API key is required'
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it('requires caller credentials on self-hosted deployments', async () => {
    setEnvFlags({ isHosted: false })
    await expect(
      getApiKeyWithBYOK('typesafe', 'jev-latest', uniqueWorkspaceId(), 'caller-key')
    ).resolves.toEqual({ apiKey: 'caller-key', isBYOK: false, source: 'caller' })
    await expect(getApiKeyWithBYOK('typesafe', 'jev-latest', uniqueWorkspaceId())).rejects.toThrow(
      'API key is required'
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK for a payer without paid access', () => {
  const HOSTED_MODEL = 'claude-fixture-hosted'

  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    mockGetHostedModels.mockReturnValue([HOSTED_MODEL])
    mockGetRotatingApiKey.mockReturnValue('platform-anthropic-key')
    mockMayUseHostedKey.mockResolvedValue(false)
  })

  it("refuses Sim's key with a paid-plan error when the caller has no key of its own", async () => {
    const workspaceId = uniqueWorkspaceId()
    const attribution = {
      billingEntity: { type: 'user' as const, id: 'free-payer' },
      payerSubscription: null,
    }

    await expect(
      getApiKeyWithBYOK('anthropic', HOSTED_MODEL, workspaceId, undefined, undefined, attribution)
    ).rejects.toMatchObject({
      statusCode: 402,
      message: expect.stringContaining('available on paid plans'),
    })
    expect(mockMayUseHostedKey).toHaveBeenCalledWith(workspaceId, attribution)
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it("serves the caller's own key as BYOK so its usage is never billed", async () => {
    await expect(
      getApiKeyWithBYOK('anthropic', HOSTED_MODEL, uniqueWorkspaceId(), 'caller-key')
    ).resolves.toEqual({ apiKey: 'caller-key', isBYOK: true, source: 'caller' })
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it('runs a workspace BYOK key without consulting the plan', async () => {
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('own-key')])
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))

    await expect(
      getApiKeyWithBYOK('anthropic', HOSTED_MODEL, uniqueWorkspaceId())
    ).resolves.toEqual({
      apiKey: 'decrypted-own-key',
      isBYOK: true,
      scope: 'workspace',
      source: 'workspace',
    })
    expect(mockMayUseHostedKey).not.toHaveBeenCalled()
  })

  it('refuses the hosted Fireworks pool the same way', async () => {
    mockGetHostedModels.mockReturnValue(['fireworks/glm-fixture'])

    await expect(
      getApiKeyWithBYOK('fireworks', 'fireworks/glm-fixture', uniqueWorkspaceId())
    ).rejects.toMatchObject({ statusCode: 402 })
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK for Fireworks', () => {
  const HOSTED_POOL_MODEL = 'fireworks/glm-5.3'

  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    setEnv({ FIREWORKS_API_KEY: 'platform-fireworks-key' })
    mockGetHostedModels.mockReturnValue([HOSTED_POOL_MODEL, 'fireworks/kimi-k3.1-pro'])
    mockGetRotatingApiKey.mockReturnValue('rotated-fireworks-key')
    ;(useProvidersStore.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      providers: {
        ollama: { models: [] },
        vllm: { models: [] },
        litellm: { models: [] },
        fireworks: { models: [] },
        together: { models: [] },
        baseten: { models: [] },
        'ollama-cloud': { models: [] },
      },
    })
  })

  it('prefers a workspace BYOK key over the platform key, as hosted models do', async () => {
    dbChainMockFns.orderBy.mockResolvedValue([storedKey('key-1')])

    const result = await getApiKeyWithBYOK('fireworks', HOSTED_POOL_MODEL, uniqueWorkspaceId())

    expect(result).toEqual({
      apiKey: 'decrypted-key-1',
      isBYOK: true,
      scope: 'workspace',
      source: 'workspace',
    })
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it('never serves the platform key to a dynamic model on hosted', async () => {
    await expect(
      getApiKeyWithBYOK('fireworks', 'fireworks/accounts/acme/models/custom', uniqueWorkspaceId())
    ).rejects.toThrow('API key is required for Fireworks')
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })

  it('falls back to the env key for any model when self-hosted', async () => {
    setEnvFlags({ isHosted: false })

    const result = await getApiKeyWithBYOK(
      'fireworks',
      'fireworks/accounts/acme/models/custom',
      uniqueWorkspaceId()
    )

    expect(result).toEqual({
      apiKey: 'platform-fireworks-key',
      isBYOK: false,
      source: 'deployment',
    })
  })
})

describe.each([
  { provider: 'together', envVar: 'TOGETHER_API_KEY', model: 'together/moonshotai/Kimi-K3' },
  { provider: 'baseten', envVar: 'BASETEN_API_KEY', model: 'baseten/moonshotai/Kimi-K3' },
])('getApiKeyWithBYOK for $provider', ({ provider, envVar, model }) => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    setEnv({ [envVar]: 'platform-env-key' })
  })

  afterEach(() => {
    setEnvFlags({ isHosted: true })
    setEnv({ [envVar]: undefined })
  })

  it("never serves Sim's env key on hosted, where no model of the provider is billed", async () => {
    await expect(getApiKeyWithBYOK(provider, model, uniqueWorkspaceId())).rejects.toThrow(
      'API key is required'
    )
  })

  it("falls back to the operator's env key when self-hosted", async () => {
    setEnvFlags({ isHosted: false })

    await expect(getApiKeyWithBYOK(provider, model, uniqueWorkspaceId())).resolves.toEqual({
      apiKey: 'platform-env-key',
      isBYOK: false,
      source: 'deployment',
    })
  })
})

describe.each([
  { provider: 'openai', model: 'gpt-4.1-mini' },
  { provider: 'anthropic', model: 'claude-sonnet-5-5' },
  { provider: 'google', model: 'gemini-3.8-flash' },
  { provider: 'mistral', model: 'mistral-large-latest' },
  { provider: 'zai', model: 'glm-5.3' },
  { provider: 'xai', model: 'grok-4.6' },
  { provider: 'kimi', model: 'kimi-k3' },
  { provider: 'typesafe', model: 'jev-latest' },
])('getApiKeyWithBYOK for $provider on self-hosted Sim', ({ provider, model }) => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: false })
    mockGetHostedModels.mockReturnValue([model])
    mockGetRotatingApiKey.mockReturnValue('operator-pool-key')
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
  })

  afterEach(() => setEnvFlags({ isHosted: true }))

  it("runs on the workspace's key, as on hosted Sim", async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([storedKey(`${provider}-workspace`)])
    await expect(
      getApiKeyWithBYOK(provider, model, uniqueWorkspaceId(), 'caller-key')
    ).resolves.toMatchObject({ apiKey: `decrypted-${provider}-workspace`, isBYOK: true })
  })

  it("uses the block's key without a workspace key, and never the operator's own key", async () => {
    dbChainMockFns.orderBy.mockResolvedValue([])
    await expect(
      getApiKeyWithBYOK(provider, model, uniqueWorkspaceId(), 'caller-key')
    ).resolves.toEqual({ apiKey: 'caller-key', isBYOK: false, source: 'caller' })
    await expect(getApiKeyWithBYOK(provider, model, uniqueWorkspaceId())).rejects.toThrow(
      'Add one under Settings → BYOK'
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK for a BYOK-only model of a hosted provider', () => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    mockGetHostedModels.mockReturnValue(['grok-4.7'])
    mockIsBYOKOnlyModel.mockImplementation((model) => model === 'grok-5-beta')
    mockGetRotatingApiKey.mockReturnValue('platform-key')
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
  })

  afterEach(() => mockIsBYOKOnlyModel.mockReturnValue(false))

  it("runs on the workspace's key, and never on Sim's", async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([storedKey('xai-workspace')])
    await expect(
      getApiKeyWithBYOK('xai', 'grok-5-beta', uniqueWorkspaceId())
    ).resolves.toMatchObject({ apiKey: 'decrypted-xai-workspace', isBYOK: true })

    dbChainMockFns.orderBy.mockResolvedValue([])
    await expect(getApiKeyWithBYOK('xai', 'grok-5-beta', uniqueWorkspaceId())).rejects.toThrow(
      'Add one under Settings → BYOK'
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })
})

describe.each([
  { provider: 'nebius', model: 'nebius/Qwen/Qwen3-30B-A3B-Instruct-2507', name: 'Nebius' },
  { provider: 'thinkingmachines', model: 'thinkingmachines/inkling', name: 'Thinking Machines' },
  { provider: 'minimax', model: 'minimax/minimax-m3', name: 'MiniMax' },
  { provider: 'alibaba', model: 'qwen4-max', name: 'Alibaba Cloud' },
  { provider: 'ollama-cloud', model: 'ollama-cloud/glm-5.3', name: 'Ollama Cloud' },
  { provider: 'kie', model: 'kie/custom', name: 'Kie' },
  {
    provider: 'vercel-ai-gateway',
    model: 'vercel-ai-gateway/anthropic/claude-haiku-4.5',
    name: 'Vercel AI Gateway',
  },
])('getApiKeyWithBYOK for BYOK-only $provider', ({ provider, model, name }) => {
  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
  })

  it('uses the configured workspace key instead of a caller key', async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([storedKey(`${provider}-workspace`)])
    await expect(
      getApiKeyWithBYOK(provider, model, uniqueWorkspaceId(), 'caller-key')
    ).resolves.toEqual({
      apiKey: `decrypted-${provider}-workspace`,
      isBYOK: true,
      source: 'workspace',
      scope: 'workspace',
    })
  })

  it('fails closed when a configured key cannot be decrypted', async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([storedKey(`${provider}-corrupt`)])
    mockDecryptSecret.mockRejectedValueOnce(new Error('cannot decrypt'))
    await expect(
      getApiKeyWithBYOK(provider, model, uniqueWorkspaceId(), 'caller-key')
    ).rejects.toThrow('Configured BYOK credentials are unavailable')
  })

  it('never falls back to a platform key when neither key is present', async () => {
    dbChainMockFns.orderBy.mockResolvedValue([])
    const error = await getApiKeyWithBYOK(provider, model, uniqueWorkspaceId()).catch((e) => e)
    expect(error).toBeInstanceOf(MissingApiKeyError)
    expect(error.message).toBe(
      `API key is required for ${name} ${model}. Add one under Settings → BYOK, or enter one in the block's API Key field.`
    )
    expect(mockGetRotatingApiKey).not.toHaveBeenCalled()
  })
})

describe('getApiKeyWithBYOK for LiteLLM', () => {
  const MODEL = 'litellm/llama-3'
  const endpointEntry = (id: string, baseUrl: string) => ({ ...storedKey(id), baseUrl })

  beforeEach(() => {
    resetDbChainMock()
    setEnvFlags({ isHosted: true })
    setEnv({ LITELLM_API_KEY: 'deployment-key' })
    mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
      decrypted: encrypted.replace('encrypted-', 'decrypted-'),
    }))
  })

  afterEach(() => setEnv({ LITELLM_API_KEY: undefined }))

  it("uses the workspace's stored endpoint and key ahead of the deployment env", async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([
      endpointEntry('litellm-1', 'https://litellm.example.com'),
    ])

    await expect(getApiKeyWithBYOK('litellm', MODEL, uniqueWorkspaceId())).resolves.toEqual({
      apiKey: 'decrypted-litellm-1',
      isBYOK: true,
      source: 'workspace',
      scope: 'workspace',
      baseUrl: 'https://litellm.example.com',
    })
  })

  it('sends a placeholder, never the deployment key, to an endpoint saved without a key', async () => {
    dbChainMockFns.orderBy.mockResolvedValueOnce([
      endpointEntry('litellm-keyless', 'https://litellm.example.com'),
    ])
    mockDecryptSecret.mockResolvedValueOnce({ decrypted: '' })

    const result = await getApiKeyWithBYOK('litellm', MODEL, uniqueWorkspaceId())

    expect(result).toMatchObject({ apiKey: 'empty', baseUrl: 'https://litellm.example.com' })
  })

  it('leaves the deployment key to the provider client when the workspace has no LiteLLM entry', async () => {
    dbChainMockFns.orderBy.mockResolvedValue([])

    await expect(getApiKeyWithBYOK('litellm', MODEL, uniqueWorkspaceId())).resolves.toEqual({
      apiKey: '',
      isBYOK: false,
      source: 'deployment',
    })
  })
})

describe('BYOK lookup retry lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetDbChainMock()
  })
  afterEach(() => vi.useRealTimers())

  it('stops retrying when the caller cancels during backoff', async () => {
    const error = new DrizzleQueryError(
      'select fixture',
      [],
      Object.assign(new Error('reset'), { code: 'ECONNRESET' })
    )
    dbChainMockFns.orderBy.mockRejectedValue(error)
    const controller = new AbortController()
    const outcome = getBYOKKey(uniqueWorkspaceId(), 'openai', { signal: controller.signal }).catch(
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(1)
    controller.abort(new Error('caller cancelled'))
    await vi.runAllTimersAsync()
    expect(await outcome).toMatchObject({ message: 'caller cancelled' })
    expect(dbChainMockFns.orderBy).toHaveBeenCalledTimes(1)
  })

  it('bounds a hung lookup and does not continue after its late result', async () => {
    const read = createDeferred<never[]>()
    dbChainMockFns.orderBy.mockReturnValueOnce(read.promise)
    const pending = getBYOKKey(uniqueWorkspaceId(), 'openai')
    const assertion = expect(pending).rejects.toThrow('deadline')
    await vi.advanceTimersByTimeAsync(5_000)
    await assertion
    read.resolve([])
    await vi.runAllTimersAsync()
    expect(dbChainMockFns.orderBy).toHaveBeenCalledTimes(1)
  })
})
