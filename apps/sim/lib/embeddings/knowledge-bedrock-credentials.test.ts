import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { apiKeyByokMock } from '@sim/testing/mocks/api-key-byok.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSend, mockGetAwsCredentials } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockGetAwsCredentials: vi.fn(() => 'deployment-credential-chain'),
}))

vi.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: vi.fn(function BedrockRuntimeClient() {
    return { send: mockSend }
  }),
  InvokeModelCommand: vi.fn(function InvokeModelCommand(input: { body: string }) {
    return { input }
  }),
}))

vi.mock('@/lib/core/config/aws', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/aws')>()),
  getAwsCredentials: mockGetAwsCredentials,
}))

vi.mock('@/lib/core/rate-limiter/provider-admission', () => ({
  waitForProviderAdmission: vi.fn(),
  ProviderQuotaExhaustedError: class ProviderQuotaExhaustedError extends Error {},
  PROVIDER_QUOTA_COOLDOWN_MS: 300_000,
  isProviderQuotaExhausted: vi.fn(async () => false),
  recordProviderCooldown: vi.fn(),
}))

vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)

import { embedKnowledgeForDeployment } from '@/lib/embeddings/client'
import { EmbeddingConfigurationError } from '@/lib/embeddings/configuration-error'
import { clearProviderClientCacheForTests } from '@/providers/client-cache'

/** A knowledge base on Titan, the one Bedrock model knowledge bases embed with; it never has keys. */
const titanKnowledgeBase = {
  model: 'amazon.titan-embed-text-v2:0',
  dimensions: 1024,
  projectInputs: null,
}

describe('knowledge-base embeddings on Bedrock', () => {
  beforeEach(() => {
    clearProviderClientCacheForTests()
    mockSend.mockImplementation(async () => ({
      body: new TextEncoder().encode(
        JSON.stringify({ embedding: Array<number>(1024).fill(0.5), inputTextTokenCount: 2 })
      ),
    }))
  })

  afterEach(resetEnvFlagsMock)

  it('refuses on a self-hosted deployment that does not lend its AWS credentials', async () => {
    setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: false })

    await expect(
      embedKnowledgeForDeployment(['hello'], titanKnowledgeBase, false)
    ).rejects.toBeInstanceOf(EmbeddingConfigurationError)
    expect(mockGetAwsCredentials).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('embeds with the deployment credentials once BEDROCK_USE_DEPLOYMENT_CREDENTIALS lends them', async () => {
    setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: true })

    const result = await embedKnowledgeForDeployment(['hello'], titanKnowledgeBase, false)

    expect(result.embeddings).toHaveLength(1)
    expect(result.isBYOK).toBe(false)
    expect(mockGetAwsCredentials).toHaveBeenCalled()
  })
})
