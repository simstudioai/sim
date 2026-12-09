import { describe, expect, it } from 'vitest'
import { codaDeletePageContentTool } from '@/tools/coda/delete_page_content'
import { codaListRowsTool } from '@/tools/coda/list_rows'
import { codaUpdateAclSettingsTool } from '@/tools/coda/update_acl_settings'
import { codaUpdateRowTool } from '@/tools/coda/update_row'
import { codaUpsertRowsTool } from '@/tools/coda/upsert_rows'
import { buildCodaUrl } from '@/tools/coda/utils'
import { ErrorExtractorId, extractErrorMessageWithId } from '@/tools/error-extractors'

const table = { accessToken: 'token', docId: 'AbCDeFGH', tableId: 'grid-pqRst-U' }

function resolveUrl<P>(url: string | ((params: P) => string), params: P): string {
  return typeof url === 'function' ? url(params) : url
}

describe('Coda request URLs', () => {
  it('encodes path segments and omits unset query params', () => {
    const url = resolveUrl(codaListRowsTool.request.url, {
      ...table,
      tableId: 'My Table',
      query: '"Status":"Done"',
      useColumnNames: true,
      limit: 10,
    })
    expect(url).toBe(
      'https://coda.io/apis/v1/docs/AbCDeFGH/tables/My%20Table/rows?query=%22Status%22%3A%22Done%22&useColumnNames=true&limit=10'
    )
  })

  it('rejects path traversal in resource identifiers', () => {
    expect(() => resolveUrl(codaListRowsTool.request.url, { ...table, tableId: '..' })).toThrow(
      'path traversal'
    )
  })
})

describe('Coda row bodies', () => {
  it('converts column maps to cells and parses key columns', () => {
    const body = codaUpsertRowsTool.request.body!({
      ...table,
      rows: JSON.stringify([{ 'c-name': 'Apple', 'c-price': 1.25 }]),
      keyColumns: 'c-name, c-sku',
    })
    expect(body).toEqual({
      rows: [
        {
          cells: [
            { column: 'c-name', value: 'Apple' },
            { column: 'c-price', value: 1.25 },
          ],
        },
      ],
      keyColumns: ['c-name', 'c-sku'],
    })
  })

  it('maps a column named cells instead of reading it as the cells wrapper', () => {
    expect(
      codaUpdateRowTool.request.body!({
        ...table,
        rowId: 'i-1',
        cells: { cells: 'x', Status: 'Done' },
      })
    ).toEqual({
      row: {
        cells: [
          { column: 'cells', value: 'x' },
          { column: 'Status', value: 'Done' },
        ],
      },
    })
    expect(
      codaUpdateRowTool.request.body!({ ...table, rowId: 'i-1', cells: { cells: 'x' } })
    ).toEqual({ row: { cells: [{ column: 'cells', value: 'x' }] } })
  })
})

describe('Coda page content and publishing bodies', () => {
  it('only sends explicitly set sharing settings', () => {
    expect(
      codaUpdateAclSettingsTool.request.body!({
        accessToken: 'token',
        docId: 'AbCDeFGH',
        allowCopying: false,
      })
    ).toEqual({ allowCopying: false })
    expect(() =>
      codaUpdateAclSettingsTool.request.body!({ accessToken: 'token', docId: 'AbCDeFGH' })
    ).toThrow('at least one')
  })
})

describe('Coda delete page content', () => {
  const page = { accessToken: 'token', docId: 'AbCDeFGH', pageId: 'canvas-1' }

  it('never clears a whole page without an explicit deleteAll', () => {
    expect(() => codaDeletePageContentTool.request.body!({ ...page })).toThrow('deleteAll')
    expect(codaDeletePageContentTool.request.body!({ ...page, deleteAll: true })).toEqual({})
    expect(
      codaDeletePageContentTool.request.body!({
        ...page,
        elementIds: 'cl-1, cl-2',
        deleteAll: true,
      })
    ).toEqual({ elementIds: ['cl-1', 'cl-2'] })
  })
})

describe('Coda pagination and errors', () => {
  it('sends only the page token when continuing a list', () => {
    expect(
      buildCodaUrl('/docs/doc/tables/grid/rows', {
        limit: 10,
        useColumnNames: true,
        pageToken: 'eyJsaW1pd',
      })
    ).toBe('https://coda.io/apis/v1/docs/doc/tables/grid/rows?pageToken=eyJsaW1pd')
    expect(buildCodaUrl('/docs', { limit: 10, pageToken: '  ' })).toBe(
      'https://coda.io/apis/v1/docs?limit=10'
    )
  })

  it('surfaces Coda schema validation detail instead of a generic Bad Request', () => {
    const data = {
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Bad Request',
      codaType: 'RequestSchemaValidationFailed',
      codaDetail: {
        issues: [
          {
            code: 'invalid_union',
            errors: [
              [{ code: 'custom', message: 'Invalid pageToken', path: ['pageToken'] }],
              [
                {
                  code: 'unrecognized_keys',
                  keys: ['limit'],
                  path: [],
                  message: 'Unrecognized key: "limit"',
                },
              ],
            ],
            path: [],
            message: 'Invalid input',
          },
        ],
      },
    }
    expect(extractErrorMessageWithId({ status: 400, data }, ErrorExtractorId.CODA_ERRORS)).toBe(
      'Bad Request: pageToken: Invalid pageToken; Unrecognized key: "limit"'
    )
    expect(
      extractErrorMessageWithId(
        { status: 404, data: { statusMessage: 'Not Found', message: 'Doc has been deleted.' } },
        ErrorExtractorId.CODA_ERRORS
      )
    ).toBe('Doc has been deleted.')
  })
})
