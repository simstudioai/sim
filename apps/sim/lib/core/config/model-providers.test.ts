import { envFlagsMockFns, resetEnvFlagsMock } from '@sim/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'

afterEach(() => {
  resetEnvFlagsMock()
})

describe('isModelProviderHidden', () => {
  it('hides nothing when neither setting is set', () => {
    expect(['openai', 'anthropic', 'bedrock'].some(isModelProviderHidden)).toBe(false)
  })

  it('keeps hiding only blacklisted providers when no allowlist is set', () => {
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['openai'])
    expect(isModelProviderHidden('OpenAI')).toBe(true)
    expect(isModelProviderHidden('anthropic')).toBe(false)
  })

  it('hides every provider the allowlist leaves out, including one Sim adds later', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    expect(isModelProviderHidden('Bedrock')).toBe(false)
    expect(isModelProviderHidden('anthropic')).toBe(true)
    expect(isModelProviderHidden('a-provider-added-next-release')).toBe(true)
  })

  it('hides an allowed provider the blacklist also names', () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock', 'anthropic'])
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['anthropic'])
    expect(isModelProviderHidden('anthropic')).toBe(true)
    expect(isModelProviderHidden('bedrock')).toBe(false)
  })
})
