import { describe, expect, it } from 'vitest'
import {
  buildWithClause,
  renderColumnSchema,
  renderEntityName,
  renderIngestMode,
  renderOperationId,
  transformColumnListResponse,
} from '@/tools/azure_data_explorer/utils'

describe('renderEntityName', () => {
  it('quotes the identifier characters Kusto allows but cannot parse bare', () => {
    expect(renderEntityName('My Table')).toBe('["My Table"]')
    expect(renderEntityName('web-requests')).toBe('["web-requests"]')
    expect(renderEntityName('prod.logs')).toBe('["prod.logs"]')
    expect(renderEntityName('1day')).toBe('["1day"]')
  })

  it('rejects characters that could terminate a quoted identifier', () => {
    expect(() => renderEntityName('Logs"] | drop table Users //')).toThrow(/Invalid entity name/)
  })
})

describe('buildWithClause', () => {
  it('returns nothing when no properties are given', () => {
    expect(buildWithClause(undefined, 'format="json"')).toBe('')
    expect(buildWithClause('   ', 'format="json"')).toBe('')
    expect(buildWithClause('with ()', 'format="json"')).toBe('')
  })

  it('accepts a clause the user already wrapped in with (...)', () => {
    expect(buildWithClause('with (format="csv")', 'format="json"')).toBe(' with (format="csv")')
  })

  it('keeps a comma that sits inside a quoted value', () => {
    expect(buildWithClause('docstring="Raw logs, archived nightly"', 'format="json"')).toBe(
      ' with (docstring="Raw logs, archived nightly")'
    )
    expect(buildWithClause(`tags="['daily','prod']"`, 'format="json"')).toBe(
      ` with (tags="['daily','prod']")`
    )
  })

  it('still separates properties on the commas between them', () => {
    expect(
      buildWithClause('docstring="Logs, raw", folder="Ingest", distributed=true', 'format="json"')
    ).toBe(' with (docstring="Logs, raw", folder="Ingest", distributed=true)')
  })

  it('rejects an unterminated quote rather than swallowing the rest of the clause', () => {
    expect(() => buildWithClause('docstring="never closed', 'format="json"')).toThrow(
      /Unterminated " quote/
    )
  })

  it('accepts the exact multi-property clause the Kusto reference shows', () => {
    // .append OldExtents with(tags='["TagA","TagB"]', ingestIfNotExists='["myTag"]')
    expect(
      buildWithClause(`tags='["TagA","TagB"]', ingestIfNotExists='["myTag"]'`, 'distributed=true')
    ).toBe(` with (tags='["TagA","TagB"]', ingestIfNotExists='["myTag"]')`)
  })

  it('rejects a value that would close the clause and extend the command', () => {
    expect(() => buildWithClause('format="json") <| evil', 'format="json"')).toThrow(
      /Invalid property/
    )
  })

  it('rejects a property that is not a name=value pair', () => {
    expect(() => buildWithClause('drop table StormEvents', 'format="json"')).toThrow(
      /Invalid property/
    )
  })
})

describe('renderColumnSchema', () => {
  it('normalizes a CSL schema and lowercases the types', () => {
    expect(renderColumnSchema('Timestamp:DateTime, Level:string, Count:LONG')).toBe(
      'Timestamp:datetime, Level:string, Count:long'
    )
  })

  it('quotes a column name that cannot be written bare', () => {
    expect(renderColumnSchema('Event Time:datetime')).toBe('["Event Time"]:datetime')
  })

  it('rejects a type Kusto does not define', () => {
    expect(() => renderColumnSchema('Amount:money')).toThrow(/Unknown column type "money"/)
  })

  it('rejects a column that is not a name:type pair', () => {
    expect(() => renderColumnSchema('Timestamp')).toThrow(/expected name:type pairs/)
  })

  it('rejects a schema that would close the column list and extend the command', () => {
    expect(() => renderColumnSchema('a:string) //')).toThrow(/Unknown column type/)
  })

  it('rejects an empty schema', () => {
    expect(() => renderColumnSchema('  ,  ')).toThrow(/Column schema is required/)
  })
})

describe('renderIngestMode', () => {
  it('defaults to the non-destructive set-or-append command', () => {
    expect(renderIngestMode(undefined)).toBe('.set-or-append')
    expect(renderIngestMode('')).toBe('.set-or-append')
  })

  it('rejects a mode that is not one of the four commands', () => {
    expect(() => renderIngestMode('drop')).toThrow(/Unknown ingest mode "drop"/)
  })
})

describe('renderOperationId', () => {
  it('rejects anything that could extend the command it lands in', () => {
    expect(() => renderOperationId('abc") | drop table X //')).toThrow(/Invalid operation ID/)
  })
})

/** Minimal stand-in for the proxy's JSON envelope. */
function proxyResponse(records: Array<Record<string, unknown>>): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      output: {
        tableName: 'Table_0',
        columns: [],
        rows: [],
        records,
        rowCount: records.length,
        totalRowCount: records.length,
        truncated: false,
      },
    }),
  } as unknown as Response
}

describe('transformColumnListResponse', () => {
  it("keeps an empty extent ID, which is how Kusto reports 'no data shard was written'", async () => {
    const transform = transformColumnListResponse('ExtentId', 'extentIds')
    const result = await transform(proxyResponse([{ ExtentId: '' }]))

    expect(result.output.extentIds).toEqual([''])
    expect(result.output.rowCount).toBe(1)
  })

  it('skips a null value rather than coercing it to a string', async () => {
    const transform = transformColumnListResponse('TableName', 'tables')
    const result = await transform(proxyResponse([{ TableName: null }, { TableName: 'Logs' }]))

    expect(result.output.tables).toEqual(['Logs'])
  })
})
