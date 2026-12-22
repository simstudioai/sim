import { describe, expect, it } from 'vitest'
import { l2Normalize } from '@/lib/embeddings/normalize'
import {
  createCohereAdapter,
  createGeminiAdapter,
  createMistralAdapter,
  createOllamaAdapter,
  createPerplexityAdapter,
} from '@/lib/embeddings/providers'

const INPUTS = ['alpha', 'beta']

function norm(vector: number[]): number {
  return Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0))
}

describe('l2Normalize', () => {
  it('leaves a zero vector alone rather than dividing by zero', () => {
    expect(l2Normalize([0, 0, 0])).toEqual([0, 0, 0])
  })
})

describe('Gemini adapter', () => {
  const adapter = createGeminiAdapter({
    modelName: 'gemini-embedding-001',
    apiKey: 'g-test',
    nativeDimensions: 3072,
  })

  it('normalizes only when the output is reduced below native', () => {
    const raw = { embeddings: [{ values: [3, 4] }] }

    // Reduced: Gemini does not normalize for us, so the adapter must.
    const reduced = adapter.buildRequest({ inputs: ['x'], taskType: 'document', dimensions: 768 })
    expect(norm(reduced.parse(raw)[0])).toBeCloseTo(1)

    // Native: Gemini already returns unit vectors, so values pass through untouched.
    const native = adapter.buildRequest({ inputs: ['x'], taskType: 'document', dimensions: 3072 })
    expect(native.parse(raw)[0]).toEqual([3, 4])
  })
})

describe('Cohere adapter', () => {
  const adapter = createCohereAdapter({
    modelName: 'embed-v4.0',
    apiKey: 'co-test',
    nativeDimensions: 1536,
  })

  it('fails loudly when the requested embedding type is missing', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document' })
    expect(() => request.parse({ embeddings: {} })).toThrow(/did not include float embeddings/)
  })

  it('normalizes reduced output, which Cohere never documents as renormalized', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document', dimensions: 256 })
    const [vector] = request.parse({ embeddings: { float: [[3, 4]] } })
    expect(norm(vector)).toBeCloseTo(1)
  })
})

describe('Mistral adapter', () => {
  const adapter = createMistralAdapter({
    modelName: 'mistral-embed',
    apiKey: 'm-test',
    nativeDimensions: 1024,
  })

  it('restores input order from the response index', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document' })
    const json = {
      data: [
        { embedding: [9, 9], index: 1 },
        { embedding: [1, 1], index: 0 },
      ],
      usage: { total_tokens: 4 },
    }
    expect(request.parse(json)).toEqual([
      [1, 1],
      [9, 9],
    ])
    expect(request.parseTokens?.(json)).toBe(4)
  })
})

describe('Perplexity v2 adapter', () => {
  it('sends the query input type for a query', () => {
    const adapter = createPerplexityAdapter({
      modelName: 'pplx-embed-v2-context-0.6b',
      apiKey: 'pplx-test',
      nativeDimensions: 1024,
    })
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'query' })
    expect(request.apiUrl).toBe('https://api.perplexity.ai/v1/embeddings')
    expect(request.body).toEqual({
      model: 'pplx-embed-v2-context-0.6b',
      input: INPUTS,
      input_type: 'query',
      encoding_format: 'base64_int8',
    })
  })

  it('sends the document input type and a reduced dimension for a document', () => {
    const adapter = createPerplexityAdapter({
      modelName: 'pplx-embed-v2-context-9b',
      apiKey: 'pplx-test',
      nativeDimensions: 2048,
    })
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document', dimensions: 1024 })
    expect(request.body).toEqual({
      model: 'pplx-embed-v2-context-9b',
      input: INPUTS,
      input_type: 'document',
      encoding_format: 'base64_int8',
      dimensions: 1024,
    })
  })
})

describe('Perplexity v1 adapter', () => {
  const adapter = createPerplexityAdapter({
    modelName: 'pplx-embed-v1-4b',
    apiKey: 'pplx-test',
    nativeDimensions: 2560,
  })

  it('omits the input type, requests int8 output and forwards a reduced dimension', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'query', dimensions: 1024 })
    expect(request.body).toEqual({
      model: 'pplx-embed-v1-4b',
      input: INPUTS,
      encoding_format: 'base64_int8',
      dimensions: 1024,
    })
  })

  it('decodes signed int8 vectors to unit vectors in input order', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document' })
    const json = {
      data: [
        { embedding: Buffer.from(Int8Array.of(0, -4)).toString('base64'), index: 1 },
        { embedding: Buffer.from(Int8Array.of(3, 4)).toString('base64'), index: 0 },
      ],
      usage: { total_tokens: 4 },
    }
    expect(request.parse(json)).toEqual([
      [0.6, 0.8],
      [0, -1],
    ])
    expect(request.parseTokens?.(json)).toBe(4)
  })

  it('rejects a response whose indices do not cover each input once', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document' })
    const embedding = Buffer.from(Int8Array.of(3, 4)).toString('base64')
    expect(() =>
      request.parse({
        data: [
          { embedding, index: 0 },
          { embedding, index: 0 },
        ],
      })
    ).toThrow(/Invalid embedding index/)
  })

  it('rejects a base64 string that does not round-trip, such as two vectors joined', () => {
    const request = adapter.buildRequest({ inputs: ['x'], taskType: 'document' })
    const encoded = Buffer.from(new Int8Array(128).fill(1)).toString('base64')
    expect(() => request.parse({ data: [{ embedding: encoded + encoded, index: 0 }] })).toThrow(
      /Invalid base64 embedding/
    )
  })
})

describe('Ollama adapter', () => {
  const adapter = createOllamaAdapter({
    modelName: 'nomic-embed-text',
    baseUrl: 'http://ollama.internal:11434',
    nativeDimensions: 1536,
  })

  it('never forwards dimensions, which older servers ignore rather than reject', () => {
    const request = adapter.buildRequest({ inputs: INPUTS, taskType: 'document', dimensions: 768 })
    expect(request.body).not.toHaveProperty('dimensions')
  })
})
