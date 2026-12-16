import {
  inspectCapability,
  KNOWLEDGE_EMBEDDINGS_CAPABILITY,
  knowledgeEmbeddingFamily,
} from '@sim/deployment-config/env-capabilities'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EMBEDDING_MODEL,
  getEmbeddingModelInfo,
  getKbEligibleModels,
  getKbEmbeddingDimensions,
  KB_EMBEDDING_STORAGE_DIMENSIONS,
} from '@/lib/embeddings/catalog'
import { isKbEmbeddingModel } from '@/lib/knowledge/embedding-models'

/**
 * `knowledgeEmbeddingFamily` decides which credential the setup CLI and the
 * capability status treat as serving knowledge embeddings. It lives in
 * `@sim/deployment-config`, which cannot import the app's model catalog, so it
 * classifies model ids by shape instead. These pin the two together: a catalog
 * model whose family the classifier gets wrong would make a correctly
 * configured deployment report as unconfigured, and an incorrectly configured
 * one report as ready.
 */
describe('knowledgeEmbeddingFamily', () => {
  /**
   * The capability also duplicates each model's storable widths, to reject a
   * width the selected model cannot emit. A width the catalog allows but the
   * capability rejects blocks a working deployment; the reverse passes a
   * configuration the runtime silently overrides.
   */
  it('accepts exactly the widths the catalog says each model can be indexed at', () => {
    for (const model of getKbEligibleModels()) {
      const widths = getKbEmbeddingDimensions(getEmbeddingModelInfo(model))
      for (const width of KB_EMBEDDING_STORAGE_DIMENSIONS) {
        const issues = inspectCapability(KNOWLEDGE_EMBEDDINGS_CAPABILITY, {
          KB_EMBEDDING_MODEL: model,
          EMBEDDING_OUTPUT_DIMS: String(width),
          OPENAI_API_KEY: 'k',
          GEMINI_API_KEY: 'k',
        }).providers.flatMap((provider) => provider.invalidFields)
        expect(issues.includes('EMBEDDING_OUTPUT_DIMS'), `${model} @ ${width}`).toBe(
          !widths.includes(width)
        )
      }
    }
  })

  /**
   * The runtime refuses to create a knowledge base on an id it does not accept,
   * so setup status must report the same id as invalid rather than configured.
   * The classifier still names the default family for it, so the credentials it
   * reports against stay the ones the default model would use.
   */
  it('agrees with the runtime on ids the runtime does not accept', () => {
    const defaultFamily = getEmbeddingModelInfo(DEFAULT_EMBEDDING_MODEL).provider
    const rejected = [
      '',
      '   ',
      'not-a-model',
      'gemini-embedding-999',
      'Gemini-Embedding-001',
      'gemini',
      'OLLAMA/nomic-embed-text',
      'ollama/',
      'toString',
      'constructor',
    ]
    for (const model of rejected) {
      expect(isKbEmbeddingModel(model), `${model} must not be a KB model`).toBe(false)
      expect(knowledgeEmbeddingFamily({ KB_EMBEDDING_MODEL: model }), model).toBe(defaultFamily)
      const invalid = inspectCapability(KNOWLEDGE_EMBEDDINGS_CAPABILITY, {
        KB_EMBEDDING_MODEL: model,
        OPENAI_API_KEY: 'k',
      }).providers.flatMap((provider) => provider.invalidFields)
      expect(invalid.includes('KB_EMBEDDING_MODEL'), model).toBe(model.trim() !== '')
    }
    expect(knowledgeEmbeddingFamily({})).toBe(defaultFamily)
  })
})
