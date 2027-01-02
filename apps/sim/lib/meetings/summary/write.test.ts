import { LLM_KEY_POOLS } from '@sim/deployment-config/env-capabilities'
import {
  dbChainMockFns,
  envFlagsMockFns,
  resetDbChainMock,
  resetEnvFlagsMock,
  resetEnvMock,
  setEnv,
  setEnvFlags,
} from '@sim/testing'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { providersMock, providersMockFns } from '@sim/testing/mocks/providers.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsageUpgradePayer } from '@/lib/billing/usage-upgrade'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import { writeSummary } from '@/lib/meetings/summary/write'
import { ProviderError } from '@/providers/types'

const { mayUseHostedKey, isEntitled } = vi.hoisted(() => ({
  mayUseHostedKey: vi.fn(),
  isEntitled: vi.fn(),
}))

vi.mock('@/providers', () => providersMock)
vi.mock('@/lib/core/security/encryption', () => encryptionMock)
vi.mock('@/lib/api-key/byok-entitlement', () => ({ isOrganizationBYOKEntitledCached: isEntitled }))
vi.mock('@/lib/billing/core/hosted-key-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/hosted-key-access')>()),
  mayUseHostedKey,
}))

const execute = providersMockFns.mockExecuteProviderRequest

const input: SummaryInput = {
  title: 'Planning',
  startedAt: new Date('2026-12-01T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Ada',
  description: null,
  attendees: [],
  ownAddress: null,
  notes: null,
  lines: [],
  givenNames: [],
  transcriptFullAtMs: null,
  url: 'https://sim.example.com/meetings/m1',
}

const payer: UsageUpgradePayer = {
  billingEntity: { type: 'organization', id: 'org-1' },
  payerSubscription: { plan: 'team', status: 'active' },
}
const onUsage = vi.fn(async () => {})
const services = {
  organizationId: 'org-1',
  payer,
  signal: new AbortController().signal,
  onUsage,
}

/** The provider, model and key of the summary's model call. */
function requested() {
  const [provider, request] = execute.mock.calls[0]
  return { provider, model: request.model, apiKey: request.apiKey, maxTokens: request.maxTokens }
}

/** A deployment with this default model and no model keys but these. */
function deployment(model: string, keys: Record<string, string> = {}) {
  setEnv({
    ...Object.fromEntries(
      Object.values(LLM_KEY_POOLS).flatMap((pool) =>
        [...pool.keys, ...('fallbackKey' in pool ? [pool.fallbackKey] : [])].map((key) => [
          key,
          undefined,
        ])
      )
    ),
    DEFAULT_MODEL: model,
    ...keys,
  })
}

/** The organization's own keys for the provider asked about, as stored. */
const organizationKeys = (...ids: string[]) =>
  dbChainMockFns.orderBy.mockResolvedValue(
    ids.map((id) => ({
      organizationId: 'org-1',
      id,
      encryptedApiKey: `encrypted-${id}`,
      baseUrl: null,
    }))
  )

function providerFailure(cause: object): ProviderError {
  return new ProviderError(
    'The provider refused the request',
    { startTime: '', endTime: '', duration: 0 },
    { cause: Object.assign(new Error('The provider refused the request'), cause) }
  )
}

beforeEach(() => {
  resetDbChainMock()
  dbChainMockFns.orderBy.mockResolvedValue([])
  encryptionMockFns.mockDecryptSecret.mockImplementation(async (value: string) => ({
    decrypted: value.replace('encrypted-', 'decrypted-'),
  }))
  isEntitled.mockResolvedValue(true)
  mayUseHostedKey.mockResolvedValue(true)
  onUsage.mockClear()
  execute.mockResolvedValue({
    content: JSON.stringify({
      title: 'Release',
      gist: 'Shipped.',
      topics: [{ heading: 'Release', points: [{ text: 'It went out.', details: [] }] }],
      nextSteps: [],
    }),
  })
})

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('writeSummary model selection', () => {
  describe('on hosted Sim', () => {
    beforeEach(() => setEnvFlags({ isHosted: true }))

    it("runs the default model on the organization's own key, and says so for billing", async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })
      organizationKeys('org-key')

      await writeSummary(input, services)

      expect(requested()).toMatchObject({
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        apiKey: 'decrypted-org-key',
      })
      expect(onUsage).toHaveBeenCalledWith(expect.any(String), expect.anything(), true)
    })

    it('sends a strict structured-output schema with no `default` keyword, which OpenAI strict mode refuses', async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })
      organizationKeys('org-key')

      await writeSummary(input, services)

      const [, request] = execute.mock.calls[0]
      expect(request.responseFormat.strict).toBe(true)
      expect(JSON.stringify(request.responseFormat.schema)).not.toContain('"default"')
    })

    it("runs on Sim's hosted key when the organization has none and its payer may use it", async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })

      await writeSummary(input, services)

      expect(requested()).toMatchObject({ apiKey: 'anthropic-platform-key', maxTokens: 20_000 })
      expect(onUsage).toHaveBeenCalledWith(expect.any(String), expect.anything(), false)
    })

    it("fails as out of usage, sending nothing, when the payer's plan may not use Sim's key", async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })
      mayUseHostedKey.mockResolvedValue(false)

      await expect(writeSummary(input, services)).rejects.toMatchObject({
        reason: 'usage_limit',
      })
      expect(execute).not.toHaveBeenCalled()
    })
    it("fails at once when the provider refuses the organization's own key", async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })
      organizationKeys('org-key')
      execute.mockRejectedValueOnce(providerFailure({ status: 401 }))

      await expect(writeSummary(input, services)).rejects.toMatchObject({
        reason: 'model_unavailable',
      })
    })

    it("leaves a refusal of Sim's own key to be tried again", async () => {
      deployment('claude-sonnet-5-5', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })
      execute.mockRejectedValueOnce(providerFailure({ status: 402 }))

      const failure = await writeSummary(input, services).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ProviderError)
    })
  })

  describe('self-hosted', () => {
    it("signs a Gemini default with the deployment's Gemini key", async () => {
      deployment('gemini-3.8-flash', { GEMINI_API_KEY: 'gemini-platform-key' })

      await writeSummary(input, services)

      expect(requested()).toMatchObject({
        provider: 'google',
        model: 'gemini-3.8-flash',
        apiKey: 'gemini-platform-key',
      })
    })

    it('runs a Bedrock default on the deployment credentials, within its output limit', async () => {
      deployment('bedrock/deepseek.v3.2')
      setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

      const summary = await writeSummary(input, services)

      expect(requested()).toMatchObject({
        provider: 'bedrock',
        model: 'bedrock/deepseek.v3.2',
        maxTokens: 8000,
      })
      expect(summary.model).toBe('bedrock/deepseek.v3.2')
    })

    it("runs a LiteLLM default on the deployment's settings when the organization's entry names its own server", async () => {
      deployment('litellm/llama-4')
      dbChainMockFns.orderBy.mockResolvedValue([
        {
          id: 'org-litellm',
          encryptedApiKey: 'encrypted-org-litellm',
          baseUrl: 'https://llm.example.com',
        },
      ])
      isEntitled.mockResolvedValue(true)

      await writeSummary(input, services)

      expect(requested()).toMatchObject({ provider: 'litellm', apiKey: '' })
      expect(onUsage).toHaveBeenCalledWith(expect.any(String), expect.anything(), false)
    })

    it('fails at once, sending nothing, without credentials for the default model', async () => {
      deployment('gpt-4.1', { ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })

      await expect(writeSummary(input, services)).rejects.toMatchObject({
        reason: 'model_unavailable',
      })
      expect(execute).not.toHaveBeenCalled()
    })

    it('never sends the transcript to a provider the deployment does not allow', async () => {
      deployment('gemini-3.8-flash', { GEMINI_API_KEY: 'gemini-platform-key' })
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
      setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

      await writeSummary(input, services)

      expect(execute.mock.calls.map(([provider]) => provider)).toEqual(['bedrock'])
    })
  })

  describe('a provider that refuses the credentials', () => {
    it.each([
      ['a rejected key', { status: 401 }],
      ['a key without access', { status: 403 }],
      ['AWS credentials that cannot sign', { name: 'CredentialsProviderError' }],
      [
        'an AWS role without access',
        { name: 'AccessDeniedException', $metadata: { httpStatusCode: 403 } },
      ],
    ])('fails at once on %s, trying no other model', async (_case, cause) => {
      deployment('gemini-3.8-flash', { GEMINI_API_KEY: 'gemini-platform-key' })
      execute.mockRejectedValueOnce(providerFailure(cause))

      await expect(writeSummary(input, services)).rejects.toMatchObject({
        reason: 'model_unavailable',
      })
      expect(execute).toHaveBeenCalledTimes(1)
    })

    it('leaves any other failure to be tried again', async () => {
      deployment('gemini-3.8-flash', { GEMINI_API_KEY: 'gemini-platform-key' })
      execute.mockRejectedValueOnce(providerFailure({ status: 429 }))

      const failure = await writeSummary(input, services).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(ProviderError)
      expect(execute).toHaveBeenCalledTimes(1)
    })
  })
})
