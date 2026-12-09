import { describe, expect, it } from 'vitest'
import { enrichTableToolParameters } from '@/lib/table/llm/enrichment'
import type { TableSummary } from '@/lib/table/types'

const TABLE: TableSummary = {
  name: 'Players',
  columns: [
    { name: 'status', type: 'string' },
    { name: 'wins', type: 'number' },
  ],
}

const V2_SCHEMA = {
  properties: {
    filter: { type: 'object' },
    order: { type: 'array' },
    columns: { type: 'array' },
    limit: { type: 'number' },
    cursor: { type: 'string' },
  },
  required: [] as string[],
}

describe('enrichTableToolParameters for table_query_rows_v2', () => {
  const { properties } = enrichTableToolParameters(V2_SCHEMA, TABLE, 'table_query_rows_v2')

  it('describes filter with the predicate grammar and real columns', () => {
    expect(properties.filter.description).toContain('status, wins')
    expect(properties.filter.description).toContain('"op"')
    expect(properties.filter.description).not.toContain('$eq')
  })
})

describe('v1 enrichment is unchanged', () => {
  it('still forces filter required and teaches $eq', () => {
    const { properties, required } = enrichTableToolParameters(
      { properties: { filter: { type: 'object' }, sort: { type: 'object' } }, required: [] },
      TABLE,
      'table_query_rows'
    )
    expect(required).toContain('filter')
    expect(properties.filter.description).toContain('$eq')
  })
})
