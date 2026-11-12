import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { embeddingsMock, embeddingsMockFns } from '@sim/testing/mocks/embeddings.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/embeddings', () => embeddingsMock)

vi.mock('@/lib/embeddings/openrouter-model-catalog.server', () => ({
  getOpenRouterEmbeddingModelMetadata: vi.fn(),
  OpenRouterEmbeddingModelNotFoundError: class OpenRouterEmbeddingModelNotFoundError extends Error {},
}))

import { executeEmbedding } from '@/lib/internal/embeddings/operations'
import { MAX_EMBEDDING_INPUTS, MAX_EMBEDDING_TOTAL_CHARS } from '@/lib/internal/embeddings/schema'

const mockEmbed = embeddingsMockFns.mockEmbed

const baseInput = {
  provider: 'openai' as const,
  apiKey: 'key',
  model: 'text-embedding-3-small',
}

describe('embedding model naming', () => {
  it('refuses a Voyage request that names no model rather than picking one', async () => {
    const response = await executeEmbedding(
      { provider: 'voyage', apiKey: 'key', input: 'hello' } as Parameters<
        typeof executeEmbedding
      >[0],
      {}
    )

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('model is required')
    expect(mockEmbed).not.toHaveBeenCalled()
  })
})

describe('embedding operation admission limits', () => {
  it('rejects a JSON-encoded array after expansion when it exceeds the item cap', async () => {
    const input = JSON.stringify(Array.from({ length: MAX_EMBEDDING_INPUTS + 1 }, () => 'x'))
    const response = await executeEmbedding({ ...baseInput, input }, {})

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain(`${MAX_EMBEDDING_INPUTS}`)
    expect(mockEmbed).not.toHaveBeenCalled()
  })

  it('rejects aggregate input characters before provider dispatch', async () => {
    const response = await executeEmbedding(
      { ...baseInput, input: 'x'.repeat(MAX_EMBEDDING_TOTAL_CHARS + 1) },
      {}
    )

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain(`${MAX_EMBEDDING_TOTAL_CHARS}`)
    expect(mockEmbed).not.toHaveBeenCalled()
  })
})

describe('Bedrock embeddings without AWS keys', () => {
  afterEach(resetEnvFlagsMock)

  const keylessBedrock = { provider: 'bedrock' as const, input: 'hello' }

  /** Hosted Sim's AWS credentials are Sim's own, so a Bedrock call must bring the caller's keys. */
  it('refuses the call on hosted Sim before any provider dispatch', async () => {
    setEnvFlags({ isHosted: true, isBedrockDeploymentCredentialsEnabled: true })

    const response = await executeEmbedding(keylessBedrock, {})

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('AWS access keys are required')
    expect(mockEmbed).not.toHaveBeenCalled()
  })

  it('refuses the call on a self-hosted deployment that does not lend its AWS credentials', async () => {
    setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: false })

    const response = await executeEmbedding(keylessBedrock, {})

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain(
      'This deployment does not lend its AWS credentials to Bedrock embeddings'
    )
    expect(mockEmbed).not.toHaveBeenCalled()
  })

  it('names the provider allowlist, not the missing credentials, when Bedrock is not allowed', async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openai'])

    const response = await executeEmbedding(keylessBedrock, {})

    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain(
      'ALLOWED_MODEL_PROVIDERS does not include bedrock'
    )
    expect(mockEmbed).not.toHaveBeenCalled()
  })

  it('embeds on the deployment credentials of a self-hosted deployment that lends them', async () => {
    setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: true })
    embeddingsMockFns.mockFindEmbeddingModelInfo.mockReturnValue({ provider: 'bedrock' })
    mockEmbed.mockResolvedValue({
      embeddings: [[0.1]],
      totalTokens: 1,
      modelName: 'amazon.titan-embed-text-v2:0',
      dimensions: 1,
    })

    const response = await executeEmbedding(keylessBedrock, {})

    expect(response.status).toBe(200)
    expect(mockEmbed).toHaveBeenCalledWith(
      ['hello'],
      expect.objectContaining({
        model: 'amazon.titan-embed-text-v2:0',
        bedrockAccessKeys: undefined,
      })
    )
  })
})
