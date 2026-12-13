import { describe, expect, it } from 'vitest'
import { fileSearchTool } from '@/tools/file/search'

describe('fileSearchTool', () => {
  it('does not invent a query param the builder already filled in', async () => {
    const enriched = await fileSearchTool.toolEnrichment?.enrichTool(
      'exact',
      { type: 'object', properties: {}, required: [] },
      fileSearchTool.description,
      {}
    )

    expect(enriched?.parameters.properties).toEqual({})
  })

  it('requests fail-closed secret provenance for returned excerpts', () => {
    expect(fileSearchTool.operation.secretProvenance?.response).toEqual({
      incomplete: 'reject',
    })
  })
})
