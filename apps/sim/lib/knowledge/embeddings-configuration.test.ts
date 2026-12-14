import { envFlagsMockFns, resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { mockEnvObject } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockOllamaMetadata } = vi.hoisted(() => ({ mockOllamaMetadata: vi.fn() }))

vi.mock('@/lib/embeddings/ollama-model-catalog.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/embeddings/ollama-model-catalog.server')>()),
  getOllamaEmbeddingModelMetadata: mockOllamaMetadata,
}))

import { getConfiguredKbEmbedding } from '@/lib/knowledge/embeddings'

describe('getConfiguredKbEmbedding', () => {
  afterEach(() => {
    resetEnvFlagsMock()
  })

  beforeEach(() => {
    mockEnvObject.KB_EMBEDDING_MODEL = undefined
    mockEnvObject.EMBEDDING_OUTPUT_DIMS = undefined
    mockOllamaMetadata.mockRejectedValue(new Error('no server configured'))
  })

  it('refuses creation when ALLOWED_MODEL_PROVIDERS leaves out every provider of the model', async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    await expect(getConfiguredKbEmbedding()).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('text-embedding-3-small) runs on openai'),
    })

    mockEnvObject.KB_EMBEDDING_MODEL = 'amazon.titan-embed-text-v2:0'
    await expect(getConfiguredKbEmbedding()).resolves.toMatchObject({
      model: 'amazon.titan-embed-text-v2:0',
    })

    mockEnvObject.KB_EMBEDDING_MODEL = undefined
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['azure-openai'])
    await expect(getConfiguredKbEmbedding()).rejects.toMatchObject({ code: 'conflict' })
    Object.assign(mockEnvObject, {
      AZURE_OPENAI_API_KEY: 'azure-key',
      AZURE_OPENAI_ENDPOINT: 'https://example.openai.azure.com',
      AZURE_OPENAI_API_VERSION: '2024-10-21',
    })
    try {
      await expect(getConfiguredKbEmbedding()).resolves.toMatchObject({
        model: 'text-embedding-3-small',
      })
    } finally {
      Object.assign(mockEnvObject, {
        AZURE_OPENAI_API_KEY: undefined,
        AZURE_OPENAI_ENDPOINT: undefined,
        AZURE_OPENAI_API_VERSION: undefined,
      })
    }
  })

  it('counts OpenRouter as a route only where the knowledge fallback chain can use it', async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['openrouter'])
    mockEnvObject.OPENROUTER_API_KEY = 'or-key'
    try {
      await expect(getConfiguredKbEmbedding()).resolves.toMatchObject({
        model: 'text-embedding-3-small',
      })
      setEnvFlags({ isHosted: true })
      await expect(getConfiguredKbEmbedding()).rejects.toMatchObject({ code: 'conflict' })
    } finally {
      mockEnvObject.OPENROUTER_API_KEY = undefined
    }
  })

  it('accepts any storable width from a model on the deployment’s own Ollama', async () => {
    mockEnvObject.KB_EMBEDDING_MODEL = 'ollama/nomic-embed-text'
    mockEnvObject.EMBEDDING_OUTPUT_DIMS = '768'
    await expect(getConfiguredKbEmbedding()).resolves.toEqual({
      model: 'ollama/nomic-embed-text',
      dimensions: 768,
    })
  })

  it('prefers a stated width over the server, and never asks when one is stated', async () => {
    mockEnvObject.KB_EMBEDDING_MODEL = 'ollama/nomic-embed-text'
    mockEnvObject.EMBEDDING_OUTPUT_DIMS = '1024'
    mockOllamaMetadata.mockResolvedValue({ id: 'nomic-embed-text:latest', dimensions: 768 })

    await expect(getConfiguredKbEmbedding()).resolves.toEqual({
      model: 'ollama/nomic-embed-text',
      dimensions: 1024,
    })
    expect(mockOllamaMetadata).not.toHaveBeenCalled()
  })

  /**
   * There is no width to fall back to: the adapter cannot ask Ollama for a
   * different one, so the platform default would pin the base at a width the
   * model does not emit and fail every document. Refusing is recoverable;
   * a base created at an impossible width is not.
   */
  it('refuses to create a base when the server cannot be asked', async () => {
    mockEnvObject.KB_EMBEDDING_MODEL = 'ollama/nomic-embed-text'
    mockOllamaMetadata.mockRejectedValue(new Error('ECONNREFUSED'))

    await expect(getConfiguredKbEmbedding()).rejects.toThrow('Set EMBEDDING_OUTPUT_DIMS')
  })

  it('refuses to create a base when the model emits a width no column can store', async () => {
    mockEnvObject.KB_EMBEDDING_MODEL = 'ollama/odd-width'
    mockOllamaMetadata.mockResolvedValue({ id: 'odd-width:latest', dimensions: 1152 })

    await expect(getConfiguredKbEmbedding()).rejects.toThrow(
      'emits 1152-dimensional vectors, which knowledge bases cannot store'
    )
  })

  it('falls back when the width has no storage column, keeping the chosen model', async () => {
    mockEnvObject.KB_EMBEDDING_MODEL = 'text-embedding-3-large'
    mockEnvObject.EMBEDDING_OUTPUT_DIMS = '1000'
    await expect(getConfiguredKbEmbedding()).resolves.toEqual({
      model: 'text-embedding-3-large',
      dimensions: 1536,
    })
  })

  /**
   * The fallback is a different provider, so a mistyped Bedrock id would send
   * documents to OpenAI; a model that cannot index a base is refused the same way.
   */
  it.each(['amazon.titan-embed-text-v2', 'text-embedding-ada-002'])(
    'refuses to create a base when KB_EMBEDDING_MODEL is %s',
    async (model) => {
      mockEnvObject.KB_EMBEDDING_MODEL = model
      await expect(getConfiguredKbEmbedding()).rejects.toThrow(
        `embedding model (KB_EMBEDDING_MODEL="${model}") is not supported`
      )
    }
  )

  it('uses the default model when KB_EMBEDDING_MODEL is unset', async () => {
    await expect(getConfiguredKbEmbedding()).resolves.toEqual({
      model: 'text-embedding-3-small',
      dimensions: 1536,
    })
  })
})
