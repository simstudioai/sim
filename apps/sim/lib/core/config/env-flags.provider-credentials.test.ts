import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/core/config/env')
vi.unmock('@/lib/core/config/env-flags')

const SELF_HOSTED_URL = 'https://sim.example.com'

/**
 * The provider-credential flags as a fresh server process with `vars` set computes them. The
 * flags are module constants, so each case re-evaluates the module against its own environment.
 */
async function loadFlags(vars: Record<string, string>) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', SELF_HOSTED_URL)
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value)
  return import('@/lib/core/config/env-flags')
}

describe('isBedrockDeploymentCredentialsEnabled', () => {
  it('is off on a self-hosted deployment that sets nothing', async () => {
    const flags = await loadFlags({})

    expect(flags.isBedrockDeploymentCredentialsEnabled).toBe(false)
  })

  it('is on when BEDROCK_USE_DEPLOYMENT_CREDENTIALS is true', async () => {
    const flags = await loadFlags({ BEDROCK_USE_DEPLOYMENT_CREDENTIALS: 'true' })

    expect(flags.isBedrockDeploymentCredentialsEnabled).toBe(true)
  })

  it('stays off when BEDROCK_USE_DEPLOYMENT_CREDENTIALS is false', async () => {
    const flags = await loadFlags({ BEDROCK_USE_DEPLOYMENT_CREDENTIALS: 'false' })

    expect(flags.isBedrockDeploymentCredentialsEnabled).toBe(false)
  })

  it('honors the deprecated NEXT_PUBLIC_BEDROCK_DEFAULT_CREDENTIALS and warns once', async () => {
    const flags = await loadFlags({ NEXT_PUBLIC_BEDROCK_DEFAULT_CREDENTIALS: 'true' })

    expect(flags.isBedrockDeploymentCredentialsEnabled).toBe(true)
    await vi.waitFor(() =>
      expect(getMockLogger('EnvFlags').warn).toHaveBeenCalledWith(
        expect.stringContaining('NEXT_PUBLIC_BEDROCK_DEFAULT_CREDENTIALS is deprecated')
      )
    )
    expect(getMockLogger('EnvFlags').warn).toHaveBeenCalledTimes(1)
  })

  it('is always off on hosted Sim, whatever the deployment sets', async () => {
    const flags = await loadFlags({
      NEXT_PUBLIC_APP_URL: 'https://www.sim.ai',
      BEDROCK_USE_DEPLOYMENT_CREDENTIALS: 'true',
      NEXT_PUBLIC_BEDROCK_DEFAULT_CREDENTIALS: 'true',
    })

    expect(flags.isHosted).toBe(true)
    expect(flags.isBedrockDeploymentCredentialsEnabled).toBe(false)
  })
})

describe('isAzureConfigured', () => {
  const AZURE_OPENAI = {
    AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com',
    AZURE_OPENAI_API_KEY: 'k',
  }
  const AZURE_ANTHROPIC = {
    AZURE_ANTHROPIC_ENDPOINT: 'https://example.services.ai.azure.com',
    AZURE_ANTHROPIC_API_KEY: 'k',
  }

  it('is off without an Azure endpoint and key', async () => {
    const flags = await loadFlags({ AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com' })

    expect(flags.isAzureConfigured).toBe(false)
  })

  /** The fields serve both families, so hiding them for one would strand the other's blocks. */
  it.each([
    ['Azure OpenAI', AZURE_OPENAI],
    ['Azure Anthropic', AZURE_ANTHROPIC],
  ])('stays off with only %s configured', async (_family, vars) => {
    const flags = await loadFlags(vars)

    expect(flags.isAzureConfigured).toBe(false)
  })

  it('is derived once both Azure families have an endpoint and key', async () => {
    const flags = await loadFlags({ ...AZURE_OPENAI, ...AZURE_ANTHROPIC })

    expect(flags.isAzureConfigured).toBe(true)
  })

  it('is not derived on hosted Sim, whose Azure credentials serve its own features', async () => {
    const flags = await loadFlags({
      NEXT_PUBLIC_APP_URL: 'https://www.sim.ai',
      ...AZURE_OPENAI,
      ...AZURE_ANTHROPIC,
    })

    expect(flags.isAzureConfigured).toBe(false)
  })

  it('honors the deprecated NEXT_PUBLIC_AZURE_CONFIGURED', async () => {
    const flags = await loadFlags({ NEXT_PUBLIC_AZURE_CONFIGURED: 'true' })

    expect(flags.isAzureConfigured).toBe(true)
  })
})

describe('Bedrock configuration the deployment cannot run', () => {
  it('warns at startup for a Bedrock DEFAULT_MODEL written with spacing or capitals', async () => {
    await loadFlags({ DEFAULT_MODEL: '  Bedrock/anthropic.claude-sonnet-5-5 ' })

    await vi.waitFor(() =>
      expect(getMockLogger('EnvFlags').warn).toHaveBeenCalledWith(
        expect.stringContaining('BEDROCK_USE_DEPLOYMENT_CREDENTIALS is not true')
      )
    )
  })

  it('warns at startup when a Titan knowledge-base model has no lent AWS credentials', async () => {
    await loadFlags({ KB_EMBEDDING_MODEL: 'amazon.titan-embed-text-v2:0' })

    await vi.waitFor(() =>
      expect(getMockLogger('EnvFlags').warn).toHaveBeenCalledWith(
        expect.stringContaining('BEDROCK_USE_DEPLOYMENT_CREDENTIALS is not true')
      )
    )
  })
})

describe('isCohereConfigured', () => {
  it('is off without a Cohere key', async () => {
    const flags = await loadFlags({})

    expect(flags.isCohereConfigured).toBe(false)
  })

  it.each(['COHERE_API_KEY', 'COHERE_API_KEY_2'])('is derived from %s', async (name) => {
    const flags = await loadFlags({ [name]: 'k' })

    expect(flags.isCohereConfigured).toBe(true)
  })

  it('honors the deprecated NEXT_PUBLIC_COHERE_CONFIGURED', async () => {
    const flags = await loadFlags({ NEXT_PUBLIC_COHERE_CONFIGURED: 'true' })

    expect(flags.isCohereConfigured).toBe(true)
  })
})
