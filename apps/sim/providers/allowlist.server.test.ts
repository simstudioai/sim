import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv } from '@sim/testing'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { reportAllowedModelProviders } from '@/providers/allowlist.server'

const logger = getMockLogger('ModelProviderAllowlist')

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('reportAllowedModelProviders', () => {
  it('stays silent when the allowlist is unset or fits the deployment', () => {
    reportAllowedModelProviders()
    setEnv({ DEFAULT_MODEL: 'bedrock/anthropic.claude-sonnet-5-5' })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue([
      'bedrock',
      'cohere',
      'perplexity',
    ])
    reportAllowedModelProviders()
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('names a mistyped id and errors that every model provider is hidden', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrok'])
    reportAllowedModelProviders()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('does not know'),
      expect.objectContaining({ unknown: ['bedrok'] })
    )
    expect(logger.error).toHaveBeenCalledTimes(1)
  })

  it('warns when no listed provider has a default model, so the default stays on a hidden one', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['ollama'])
    reportAllowedModelProviders()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('DEFAULT_MODEL'),
      expect.objectContaining({ defaultModel: 'claude-sonnet-5-6' })
    )
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("stays quiet when the default moves to a listed provider's own default", () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    reportAllowedModelProviders()
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })
})
