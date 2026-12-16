import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { XlsxParser } from '@/lib/file-parsers/xlsx-parser'

function workbookBuffer(sheet: XLSX.WorkSheet, bookType: XLSX.BookType = 'xlsx'): Buffer {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Sheet1')
  return XLSX.write(book, { type: 'buffer', bookType }) as Buffer
}

/**
 * Three populated rows and one stray value at row 200,000: the shape that
 * exhausted an 8 GB worker when the whole range was converted.
 */
function strayValueWorkbook(): Buffer {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['header-a', 'header-b'],
    ['row-1-a', 'row-1-b'],
    ['row-2-a', 'row-2-b'],
  ])
  sheet.A200000 = { t: 's', v: 'stray' }
  sheet['!ref'] = 'A1:B200000'
  return workbookBuffer(sheet)
}

describe('XlsxParser preview bound', () => {
  it('converts only the preview window, not the whole used range', async () => {
    const toJson = vi.spyOn(XLSX.utils, 'sheet_to_json')

    await new XlsxParser().parseBuffer(strayValueWorkbook())

    expect(toJson).toHaveBeenCalled()
    const options = toJson.mock.calls[0][1] as {
      range?: { s: { r: number; c: number }; e: { r: number; c: number } }
      defval?: unknown
      raw?: boolean
    }

    /**
     * The row cap used to be applied AFTER conversion, so it bounded the emitted
     * string while the allocation it was meant to bound had already happened.
     * Passing the window into the conversion is what makes the cap real.
     */
    expect(options.range).toBeDefined()
    const rowsRequested =
      (options.range as { s: { r: number }; e: { r: number } }).e.r -
      (options.range as { s: { r: number }; e: { r: number } }).s.r +
      1
    expect(rowsRequested).toBeLessThanOrEqual(1000)
    const columnsRequested =
      (options.range as { s: { c: number }; e: { c: number } }).e.c -
      (options.range as { s: { c: number }; e: { c: number } }).s.c +
      1
    expect(columnsRequested).toBeLessThanOrEqual(256)

    /**
     * `defval` made every cell in the range materialize, so allocation scaled
     * with columns x declared rows — and, because no row was left empty, it
     * silently defeated the `blankrows: false` sitting beside it.
     */
    expect(options.defval).toBeUndefined()

    /**
     * Display text, not stored values: without `raw: false` a date indexes as
     * its serial and `20%` as `0.2`, unlike the Sheets and Excel connectors.
     */
    expect(options.raw).toBe(false)
  })

  it('caps a sheet that uses more than 256 columns before conversion', async () => {
    const row = Array.from({ length: 300 }, (_, column) => `c${column + 1}`)
    const buffer = workbookBuffer(XLSX.utils.aoa_to_sheet([row]))
    const toJson = vi.spyOn(XLSX.utils, 'sheet_to_json')

    const result = await new XlsxParser().parseBuffer(buffer)
    const options = toJson.mock.calls[0][1] as {
      range: { s: { c: number }; e: { c: number } }
    }

    expect(options.range.e.c - options.range.s.c + 1).toBe(256)
    expect(result.metadata?.truncated).toBe(true)
    expect(result.content).toContain('300 total columns, showing first 256')
  })

  it.each(['xlsx', 'xlsb', 'xls', 'ods'] as const)(
    'sizes a padded %s sheet from its values and keeps its title row plain',
    async (bookType) => {
      const sheet = XLSX.utils.aoa_to_sheet([
        ['Quarterly report'],
        ['Name', 'Region', 'Total'],
        ['Widget', 'West', '12'],
      ])
      sheet.Z5000 = { t: 's', v: '' }
      sheet['!ref'] = 'A1:Z5000'

      const result = await new XlsxParser().parseBuffer(workbookBuffer(sheet, bookType))

      expect(result.content).toBe(
        '=== Sheet: Sheet1 ===\nQuarterly report\nName\tRegion\tTotal\nWidget\tWest\t12'
      )
      expect(result.metadata).toMatchObject({ totalRows: 3, truncated: false })
    }
  )

  it.each([
    { rows: 1000, truncated: false },
    { rows: 1001, truncated: true },
  ])('counts $rows used rows from where the range starts', async ({ rows, truncated }) => {
    const data = Array.from({ length: rows }, (_, row) => [`r${row + 1}`])
    const sheet = XLSX.utils.sheet_add_aoa({}, data, { origin: 'C5' })
    sheet['!ref'] = 'C5:Z5000'

    const result = await new XlsxParser().parseBuffer(workbookBuffer(sheet))

    expect(result.metadata).toMatchObject({ totalRows: rows, truncated })
    expect(result.content.includes('1,001 total rows, showing first 1,000')).toBe(truncated)
  })

  it('reports truncation when every value sits past the preview window', async () => {
    const sheet = XLSX.utils.sheet_add_aoa({}, [['late']], { origin: 'A1500' })
    sheet['!ref'] = 'A1:A1500'

    const result = await new XlsxParser().parseBuffer(workbookBuffer(sheet))

    expect(result.metadata).toMatchObject({ truncated: true, degraded: true })
    expect(result.content).not.toContain('[Empty sheet]')
  })

  it('reports a sheet with no values as empty', async () => {
    const sheet: XLSX.WorkSheet = { '!ref': 'A1:Z5000', B2: { t: 's', v: '' } }

    const result = await new XlsxParser().parseBuffer(workbookBuffer(sheet))

    expect(result.content).toBe('=== Sheet: Sheet1 ===\n[Empty sheet]')
    expect(result.metadata).toMatchObject({ totalRows: 0, truncated: false, degraded: true })
  })

  it('hard-caps rendered content and bounds sampled metadata independently', async () => {
    const repeatedCell = 'x'.repeat(500)
    const rows = Array.from({ length: 100 }, () => Array.from({ length: 256 }, () => repeatedCell))
    const sheet = XLSX.utils.aoa_to_sheet(rows)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Dense')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    const result = await new XlsxParser().parseBuffer(buffer)
    const sampledData = result.metadata?.sampledData as string[][]
    const sampledCharacters = sampledData.flat().reduce((sum, value) => sum + value.length, 0)

    expect(result.metadata?.contentSize).toBeLessThanOrEqual(10 * 1024 * 1024)
    expect(result.content.length).toBeLessThan(10 * 1024 * 1024 + 200)
    expect(sampledData.every((row) => row.length <= 32)).toBe(true)
    expect(sampledData.flat().every((value) => value.length <= 256)).toBe(true)
    expect(sampledCharacters).toBe(100 * 32 * 256)
  })

  it('preserves a long cell in full when the aggregate output remains within budget', async () => {
    const longCell = 'x'.repeat(2_000)
    const sheet = XLSX.utils.aoa_to_sheet([['header'], [longCell]])
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Long cell')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    const result = await new XlsxParser().parseBuffer(buffer)

    expect(result.metadata?.truncated).toBe(false)
    expect(result.content).toContain(longCell)
  })

  it('measures the rendered content cap in UTF-8 bytes', async () => {
    const rows = Array.from({ length: 50 }, () =>
      Array.from({ length: 256 }, () => '🚀'.repeat(300))
    )
    const sheet = XLSX.utils.aoa_to_sheet(rows)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Unicode')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    const result = await new XlsxParser().parseBuffer(buffer)

    expect(Buffer.byteLength(result.content, 'utf8')).toBeLessThanOrEqual(10 * 1024 * 1024)
    expect(result.content).toContain('Content truncated due to size limits')
  })
})
