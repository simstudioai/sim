import { resetEnvFlagsMock, resetEnvMock, setEnv, setEnvFlags } from '@sim/testing'
import { providersMock, providersMockFns } from '@sim/testing/mocks/providers.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import { writeSummary } from '@/lib/meetings/summary/write'

vi.mock('@/providers', () => providersMock)

const execute = providersMockFns.mockExecuteProviderRequest

const input: SummaryInput = {
  title: 'Planning',
  startedAt: new Date('2026-12-01T17:00:00Z'),
  timeZone: 'UTC',
  ownerName: 'Ada',
  description: null,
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
})
