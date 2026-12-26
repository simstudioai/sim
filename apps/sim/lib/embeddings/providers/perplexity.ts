import { l2Normalize } from '@/lib/embeddings/normalize'
import type { EmbeddingAdapterFactory, EmbeddingTaskType } from '@/lib/embeddings/types'

/** Perplexity's embeddings endpoint accepts at most 512 inputs per request. */
const PERPLEXITY_MAX_ITEMS_PER_REQUEST = 512

/**
 * The v2 models accept only `query` and `document`. The catalog offers no other
 * task type for them, so the rest map to `document`.
 */
const PERPLEXITY_INPUT_TYPES: Record<EmbeddingTaskType, 'query' | 'document'> = {
  document: 'document',
  query: 'query',
  similarity: 'document',
  classification: 'document',
  clustering: 'document',
}

interface PerplexityEmbeddingResponse {
  data: Array<{ embedding: string; index: number }>
  usage?: { prompt_tokens?: number; total_tokens?: number }
}

/**
 * The Perplexity `/v1/embeddings` endpoint does not support float encoding.
 * This adapter requests `base64_int8` and decodes each vector as signed 8-bit
 * integers. It normalizes nonzero vectors and leaves zero vectors unchanged.
 * The dot product of two normalized nonzero vectors equals the cosine
 * similarity of the decoded vectors. Each index must occur once so the adapter
 * can restore input order. The v2 models require `input_type`, so the adapter
 * sends one for them. The v1 models take no `input_type`, so the adapter leaves
 * it out.
 */
export const createPerplexityAdapter: EmbeddingAdapterFactory = ({ modelName, apiKey }) => ({
  maxItemsPerRequest: PERPLEXITY_MAX_ITEMS_PER_REQUEST,
  buildRequest: ({ inputs, taskType, dimensions }) => ({
    apiUrl: 'https://api.perplexity.ai/v1/embeddings',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Sim/1.0 (+https://sim.ai)',
      'X-Pplx-Integration': 'sim',
    },
    body: {
      model: modelName,
      input: inputs,
      ...(modelName.startsWith('pplx-embed-v2-') && {
        input_type: PERPLEXITY_INPUT_TYPES[taskType],
      }),
      encoding_format: 'base64_int8',
      ...(dimensions !== undefined && { dimensions }),
    },
    parse: (json) => {
      const { data } = json as PerplexityEmbeddingResponse
      const sorted = [...data].sort((a, b) => a.index - b.index)
      if (sorted.some((item, position) => item.index !== position)) {
        throw new Error('Invalid embedding index')
      }
      return sorted.map((item) => {
        /** `Buffer.from` also accepts an array, which would decode to a wrong vector. */
        if (typeof item.embedding !== 'string') {
          throw new Error('Invalid base64 embedding')
        }
        const bytes = Buffer.from(item.embedding, 'base64')
        if (bytes.toString('base64') !== item.embedding) {
          throw new Error('Invalid base64 embedding')
        }
        return l2Normalize(Array.from(new Int8Array(bytes)))
      })
    },
    parseTokens: (json) => (json as PerplexityEmbeddingResponse).usage?.total_tokens,
  }),
})
