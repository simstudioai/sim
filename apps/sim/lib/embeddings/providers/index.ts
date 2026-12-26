import { createAzureOpenAIAdapter } from '@/lib/embeddings/providers/azure-openai'
import { createBedrockAdapter } from '@/lib/embeddings/providers/bedrock'
import { createCohereAdapter } from '@/lib/embeddings/providers/cohere'
import { createGeminiAdapter } from '@/lib/embeddings/providers/gemini'
import { createMistralAdapter } from '@/lib/embeddings/providers/mistral'
import { createOllamaAdapter } from '@/lib/embeddings/providers/ollama'
import { createOpenAIAdapter } from '@/lib/embeddings/providers/openai'
import { createOpenRouterAdapter } from '@/lib/embeddings/providers/openrouter'
import { createPerplexityAdapter } from '@/lib/embeddings/providers/perplexity'
import type {
  AzureEmbeddingAdapterContext,
  BedrockEmbeddingAdapterContext,
  EmbeddingAdapterFactory,
  EmbeddingProviderKind,
  OllamaEmbeddingAdapterContext,
} from '@/lib/embeddings/types'

/**
 * Azure, Ollama, and Bedrock keep their own context types so their routing
 * fields stay required and, for Ollama and Bedrock, so no caller can hand them
 * an API key they have no way to send.
 */
type AdapterFactoryFor<K extends EmbeddingProviderKind> = K extends 'azure-openai'
  ? EmbeddingAdapterFactory<AzureEmbeddingAdapterContext>
  : K extends 'ollama'
    ? EmbeddingAdapterFactory<OllamaEmbeddingAdapterContext>
    : K extends 'bedrock'
      ? EmbeddingAdapterFactory<BedrockEmbeddingAdapterContext>
      : EmbeddingAdapterFactory

const ADAPTER_FACTORIES: { [K in EmbeddingProviderKind]: AdapterFactoryFor<K> } = {
  openai: createOpenAIAdapter,
  'azure-openai': createAzureOpenAIAdapter,
  openrouter: createOpenRouterAdapter,
  gemini: createGeminiAdapter,
  cohere: createCohereAdapter,
  mistral: createMistralAdapter,
  perplexity: createPerplexityAdapter,
  ollama: createOllamaAdapter,
  bedrock: createBedrockAdapter,
}

export function getAdapterFactory<K extends EmbeddingProviderKind>(
  provider: K
): AdapterFactoryFor<K> {
  return ADAPTER_FACTORIES[provider]
}

export {
  createCohereAdapter,
  createGeminiAdapter,
  createMistralAdapter,
  createOllamaAdapter,
  createPerplexityAdapter,
}
