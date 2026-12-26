import { describe, expect, it } from 'vitest'
import { embeddingsCohereTool } from '@/tools/embeddings/cohere'
import { embeddingsGeminiTool } from '@/tools/embeddings/gemini'
import { embeddingsMistralTool } from '@/tools/embeddings/mistral'
import { embeddingsOpenAITool } from '@/tools/embeddings/openai'
import { embeddingsOpenRouterTool } from '@/tools/embeddings/openrouter'
import { embeddingsPerplexityTool } from '@/tools/embeddings/perplexity'
import { embeddingsTool as legacyOpenAIEmbeddingsTool } from '@/tools/openai/embeddings'

const ALL_TOOLS = [
  embeddingsOpenAITool,
  embeddingsGeminiTool,
  embeddingsCohereTool,
  embeddingsMistralTool,
  embeddingsOpenRouterTool,
  embeddingsPerplexityTool,
  legacyOpenAIEmbeddingsTool,
]

/**
 * `input` is the only param that leaves as model-visible content. Without a
 * `modelInput` declaration the projection layer fails open — a secret
 * interpolated into the input would reach the provider as plaintext — so every
 * tool built from the factory, including the legacy alias, must declare it.
 */
describe('embeddings tools model-input projection', () => {
  it('selects only the input field, never the API key', () => {
    for (const tool of ALL_TOOLS) {
      const modelInput = tool.operation.modelInput
      if (modelInput?.mode !== 'project') throw new Error(`${tool.id} does not project`)

      expect(
        modelInput.select({
          input: 'embed me',
          apiKey: 'sk-secret',
          model: 'text-embedding-3-small',
        } as never)
      ).toEqual({ input: 'embed me' })
    }
  })
})
