import { describe, expect, it } from 'vitest'
import { JinaBlock } from '@/blocks/blocks/jina'

describe('jina_search request', () => {
  it("drops Read URL's stored format and image values on Search", () => {
    const raw = { operation: 'jina_search', returnFormat: 'screenshot', retainImages: 'none' }
    const merged = { ...raw, ...JinaBlock.tools.config?.params?.(raw) }

    expect(merged.returnFormat).toBeUndefined()
    expect(merged.retainImages).toBeUndefined()
  })
})
