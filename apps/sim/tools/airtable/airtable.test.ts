import { describe, expect, it } from 'vitest'
import { airtableCreateRecordsTool } from '@/tools/airtable/create_records'
import { airtableListRecordsTool } from '@/tools/airtable/list_records'
import { airtableUpdateMultipleRecordsTool } from '@/tools/airtable/update_multiple_records'
import { airtableUpdateRecordTool } from '@/tools/airtable/update_record'
import { airtableUpsertRecordsTool } from '@/tools/airtable/upsert_records'
import { airtableTableUrl } from '@/tools/airtable/utils'

const nestedFields = {
  StringBoolean: 'false',
  StringNumber: '42',
  Boolean: true,
  Number: 42,
  Nested: {
    values: ['true', false, '001'],
  },
}

const baseParams = {
  accessToken: 'token',
  baseId: 'app123',
  tableId: 'tbl123',
}

const requestCases = [
  {
    operation: 'create records',
    buildBody: (typecast?: boolean) =>
      airtableCreateRecordsTool.request.body!({
        ...baseParams,
        records: [{ fields: nestedFields }],
        typecast,
      }),
    body: {
      records: [{ fields: nestedFields }],
    },
  },
  {
    operation: 'update record',
    buildBody: (typecast?: boolean) =>
      airtableUpdateRecordTool.request.body!({
        ...baseParams,
        recordId: 'rec123',
        fields: nestedFields,
        typecast,
      }),
    body: {
      fields: nestedFields,
    },
  },
  {
    operation: 'update multiple records',
    buildBody: (typecast?: boolean) =>
      airtableUpdateMultipleRecordsTool.request.body!({
        ...baseParams,
        records: [{ id: 'rec123', fields: nestedFields }],
        typecast,
      }),
    body: {
      records: [{ id: 'rec123', fields: nestedFields }],
    },
  },
  {
    operation: 'upsert records',
    buildBody: (typecast?: boolean) =>
      airtableUpsertRecordsTool.request.body!({
        ...baseParams,
        records: [{ fields: nestedFields }],
        fieldsToMergeOn: ['External ID'],
        typecast,
      }),
    body: {
      performUpsert: { fieldsToMergeOn: ['External ID'] },
      records: [{ fields: nestedFields }],
    },
  },
] as const

describe.each(requestCases)('Airtable $operation request body', ({ buildBody, body }) => {
  it('omits typecast when unset and preserves nested values', () => {
    expect(buildBody()).toEqual(body)
  })

  it('includes typecast false at the request-body root', () => {
    expect(buildBody(false)).toEqual({ ...body, typecast: false })
  })
})

describe('airtable_list_records page size', () => {
  function listPageSize(pageSize: number): unknown {
    const { body: buildBody } = airtableListRecordsTool.request
    if (!buildBody) throw new Error('list records must build a body')
    const body = buildBody({
      accessToken: 't',
      baseId: 'app1',
      tableId: 'tbl1',
      pageSize,
    })
    return (body as Record<string, unknown>).pageSize
  }

  it('clamps the page size to the documented 1 to 100 range', () => {
    expect(listPageSize(500)).toBe(100)
    expect(listPageSize(2.7)).toBe(2)
    expect(listPageSize(-3)).toBe(1)
    expect(listPageSize(0)).toBe(1)
  })
})

describe('airtable_list_records long formula', () => {
  it('keeps a formula past the 16,000-character URL limit out of the URL', () => {
    const params = {
      accessToken: 't',
      baseId: 'app1',
      tableId: 'tbl1',
      filterFormula: `OR(${Array.from({ length: 2000 }, (_, i) => `{Id}="${i}"`).join(',')})`,
    }
    const { url, body } = airtableListRecordsTool.request
    if (typeof url !== 'function') throw new Error('list records url must be a builder')
    if (!body) throw new Error('list records must build a body')

    expect(url(params).length).toBeLessThan(16_000)
    expect(body(params)).toMatchObject({ filterByFormula: params.filterFormula })
  })
})

describe('airtableTableUrl table segment', () => {
  it.each([
    { tableId: 'My%20Table', path: '/v0/app1/My%20Table' },
    { tableId: 'My Table', path: '/v0/app1/My%20Table' },
    { tableId: 'A/B', path: '/v0/app1/A%2FB' },
    { tableId: '%252e%252e', path: '/v0/app1/%252e%252e' },
    { tableId: '100% Done', path: '/v0/app1/100%25%20Done' },
  ])('addresses $tableId as $path', ({ tableId, path }) => {
    expect(new URL(airtableTableUrl({ baseId: 'app1', tableId })).pathname).toBe(path)
  })

  it.each([
    { baseId: 'app1', tableId: '%2e%2e' },
    { baseId: 'app1', tableId: '.%2e' },
    { baseId: 'app1', tableId: '..' },
    { baseId: 'app/x', tableId: 'tbl1' },
  ])('refuses $baseId / $tableId', (params) => {
    expect(() => airtableTableUrl(params)).toThrow()
  })
})
