import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { providersMock, providersMockFns } from '@sim/testing/mocks/providers.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import { writeSummary } from '@/lib/meetings/summary/write'
import { ProviderError } from '@/providers/types'

vi.mock('@/providers', () => providersMock)

const execute = providersMockFns.mockExecuteProviderRequest

const input: SummaryInput = {
  title: 'Planning',
  startedAt: new Date('2026-12-01T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Ada',
  description: null,
  attendees: [],
  notes: null,
  lines: [],
  transcriptFullAtMs: null,
  url: 'https://sim.example.com/meetings/m1',
}

const services = { signal: new AbortController().signal, onUsage: async () => {} }

/** The provider, model, key and output budget of the summary's model call. */
function requested() {
  const [provider, request] = execute.mock.calls[0]
  return { provider, model: request.model, apiKey: request.apiKey, maxTokens: request.maxTokens }
}

beforeEach(() => {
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
  it('runs a Bedrock default on the AWS credential chain, within its output limit', async () => {
    setEnv({ DEFAULT_MODEL: 'bedrock/deepseek.v3.2' })
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

    const summary = await writeSummary(input, services)

    expect(requested()).toEqual({
      provider: 'bedrock',
      model: 'bedrock/deepseek.v3.2',
      apiKey: undefined,
      maxTokens: 8000,
    })
    expect(summary.model).toBe('bedrock/deepseek.v3.2')
  })

  it("signs a Gemini default with the platform's Gemini key", async () => {
    setEnv({ DEFAULT_MODEL: 'gemini-3.8-flash', GEMINI_API_KEY: 'gemini-platform-key' })

    await writeSummary(input, services)

    expect(requested()).toMatchObject({
      provider: 'google',
      model: 'gemini-3.8-flash',
      apiKey: 'gemini-platform-key',
    })
  })

  it('runs the built-in default when the deployment does not lend its AWS credentials to a Bedrock default', async () => {
    setEnv({
      DEFAULT_MODEL: 'bedrock/deepseek.v3.2',
      ANTHROPIC_API_KEY_1: 'anthropic-platform-key',
    })

    const summary = await writeSummary(input, services)

    expect(requested()).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      apiKey: 'anthropic-platform-key',
    })
    expect(summary.model).toBe('claude-sonnet-5-5')
  })

  it('runs the built-in default when the platform holds no key for the configured model', async () => {
    setEnv({ DEFAULT_MODEL: 'gpt-4.1', ANTHROPIC_API_KEY_1: 'anthropic-platform-key' })

    const summary = await writeSummary(input, services)

    expect(requested()).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      apiKey: 'anthropic-platform-key',
      maxTokens: 20_000,
    })
    expect(summary.model).toBe('claude-sonnet-5-5')
  })

  it('sends the transcript nowhere when the built-in default it would fall back to is not allowed', async () => {
    setEnv({
      DEFAULT_MODEL: 'bedrock/deepseek.v3.2',
      ANTHROPIC_API_KEY_1: 'anthropic-platform-key',
    })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])

    await expect(writeSummary(input, services)).rejects.toThrow('ALLOWED_MODEL_PROVIDERS')
    expect(execute).not.toHaveBeenCalled()
  })

  describe('a Bedrock default the deployment credentials cannot sign', () => {
    beforeEach(() => {
      setEnv({
        DEFAULT_MODEL: 'bedrock/deepseek.v3.2',
        ANTHROPIC_API_KEY_1: 'anthropic-platform-key',
      })
      setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })
    })

    function bedrockFailure(name: string, httpStatusCode: number): Error {
      const awsError = Object.assign(new Error('AWS refused the request'), {
        name,
        $metadata: { httpStatusCode },
      })
      return new ProviderError(
        awsError.message,
        { startTime: '', endTime: '', duration: 0 },
        { cause: awsError }
      )
    }

    it.each([
      ['an unresolvable credential chain', 'CredentialsProviderError', 0],
      ['rejected credentials', 'UnrecognizedClientException', 403],
      ['a role without Bedrock access', 'AccessDeniedException', 403],
      ['expired credentials', 'ExpiredTokenException', 400],
    ])('falls back to the built-in model on %s', async (_case, name, status) => {
      execute.mockRejectedValueOnce(bedrockFailure(name, status))

      const summary = await writeSummary(input, services)

      expect(summary.model).toBe('claude-sonnet-5-5')
      expect(execute.mock.calls.at(-1)?.[0]).toBe('anthropic')
      expect(execute.mock.calls.at(-1)?.[1]).toMatchObject({ apiKey: 'anthropic-platform-key' })
    })

    it('fails with the AWS error instead of sending the transcript to a provider not allowed', async () => {
      envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
      execute.mockRejectedValueOnce(bedrockFailure('AccessDeniedException', 403))

      await expect(writeSummary(input, services)).rejects.toThrow('AWS refused the request')
      expect(execute.mock.calls.map(([provider]) => provider)).toEqual(['bedrock'])
    })

    it('fails on any other Bedrock error rather than switching models', async () => {
      execute.mockRejectedValueOnce(bedrockFailure('ThrottlingException', 429))

      await expect(writeSummary(input, services)).rejects.toThrow('AWS refused the request')
      expect(execute).toHaveBeenCalledTimes(1)
    })
  })
})
