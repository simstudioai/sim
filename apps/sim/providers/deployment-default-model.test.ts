import { envFlagsMockFns, resetEnvFlagsMock, resetEnvMock, setEnv } from '@sim/testing'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_BLOCK_MODEL } from '@/providers/default-model'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'

const BEDROCK_SONNET = 'bedrock/anthropic.claude-sonnet-5-5'
const warn = getMockLogger('DeploymentDefaultModel').warn

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('resolveDeploymentDefaultModel', () => {
  it('runs the built-in default when DEFAULT_MODEL is unset or blank', () => {
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
    setEnv({ DEFAULT_MODEL: '   ' })
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
    expect(warn).not.toHaveBeenCalled()
  })

  it('runs a gateway model named by its namespace', () => {
    setEnv({ DEFAULT_MODEL: 'ollama/llama3.1:8b' })
    expect(resolveDeploymentDefaultModel()).toBe('ollama/llama3.1:8b')
  })

  it('runs the configured catalog model, in the catalog spelling', () => {
    setEnv({ DEFAULT_MODEL: ` ${BEDROCK_SONNET} ` })
    expect(resolveDeploymentDefaultModel()).toBe(BEDROCK_SONNET)
    setEnv({ DEFAULT_MODEL: 'Bedrock/Anthropic.Claude-Sonnet-5-5' })
    expect(resolveDeploymentDefaultModel()).toBe(BEDROCK_SONNET)
  })

  it.each([
    'claude-sonnet-99',
    'sim-auto',
    'https://models.example.com/v1',
    'litellm/https://user:token@models.internal.example.com',
    'jev-latest',
    'nebius/deepseek-ai/DeepSeek-V4-Pro',
  ])(
    'falls back to the built-in default, warning once, for an id it cannot run: %s',
    (configured) => {
      setEnv({ DEFAULT_MODEL: configured })
      expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
      expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
      expect(warn).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    ['https://user:token@logs.internal.example.com/v1', '[redacted]'],
    ['claude-sonnet-98', 'claude-sonnet-98'],
  ])('logs a rejected value only when it is shaped like a model id: %s', (configured, logged) => {
    setEnv({ DEFAULT_MODEL: configured })
    resolveDeploymentDefaultModel()
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ configured: logged })
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('token')
  })

  it('falls back when BLACKLISTED_PROVIDERS hides the model', () => {
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET })
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(['bedrock'])
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('keeps a default on a provider ALLOWED_MODEL_PROVIDERS names', () => {
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    expect(resolveDeploymentDefaultModel()).toBe(BEDROCK_SONNET)
    expect(warn).not.toHaveBeenCalled()
  })

  it.each<[string, string[], string[]]>([
    ['ALLOWED_MODEL_PROVIDERS leaves its provider out', ['anthropic'], []],
    ['BLACKLISTED_PROVIDERS hides a provider the allowlist names', ['bedrock'], ['bedrock']],
  ])('falls back when %s', (_condition, allowed, blocked) => {
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET })
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(allowed)
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(blocked)
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it.each(['bedrock/anthropic.*', BEDROCK_SONNET])(
    'falls back when BLACKLISTED_MODELS hides the model: %s',
    (blacklisted) => {
      setEnv({ DEFAULT_MODEL: BEDROCK_SONNET, BLACKLISTED_MODELS: blacklisted })
      expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
      expect(warn).toHaveBeenCalledTimes(1)
    }
  )

  it('answers afresh when a setting changes', () => {
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET, BLACKLISTED_MODELS: 'gpt-*' })
    expect(resolveDeploymentDefaultModel()).toBe(BEDROCK_SONNET)
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET, BLACKLISTED_MODELS: 'bedrock/*' })
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
  })

  it('answers afresh when the allowlist changes', () => {
    setEnv({ DEFAULT_MODEL: BEDROCK_SONNET })
    expect(resolveDeploymentDefaultModel()).toBe(BEDROCK_SONNET)
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])
    expect(resolveDeploymentDefaultModel()).toBe(DEFAULT_BLOCK_MODEL)
  })
})
