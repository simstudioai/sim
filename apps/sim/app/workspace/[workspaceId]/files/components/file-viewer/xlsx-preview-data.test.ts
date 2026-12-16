import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  readXlsxPreviewData,
  readXlsxWorkbook,
  XLSX_MAX_COLUMNS,
  XLSX_MAX_ROWS,
  type XlsxPreviewData,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/xlsx-preview-data'

function texts(rows: XlsxPreviewData['rows']): string[][] {
  return rows.map((row) => row.cells.map((cell) => cell.text))
}

/** Writes and re-reads a sheet so it carries what an uploaded file does, such as `!cols`. */
function roundTrip(sheet: XLSX.WorkSheet): XLSX.WorkSheet {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1')
  const bytes: ArrayBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })
  return readXlsxWorkbook(XLSX, bytes).Sheets.Sheet1
}

describe('readXlsxPreviewData', () => {
  it('shows every filled column when row 1 is a title', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Vendor questionnaire'],
      ['#', 'Question', 'Answer'],
      ['1.01', 'Is data encrypted at rest?', 'Yes'],
    ])

    const result = readXlsxPreviewData(XLSX, sheet)

    expect(result.columns.map((column) => column.label)).toEqual(['A', 'B', 'C'])
    expect(texts(result.rows)).toEqual([
      ['Vendor questionnaire', '', ''],
      ['#', 'Question', 'Answer'],
      ['1.01', 'Is data encrypted at rest?', 'Yes'],
    ])
    expect(result.rows.map((row) => row.number)).toEqual([1, 2, 3])
  })

  it('stops at the last value when the saved range runs far past it', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['a', 'b'],
      ['c', 'd'],
    ])
    sheet['!ref'] = 'A1:XFD1048576'

    const result = readXlsxPreviewData(XLSX, sheet)

    expect(result.columns).toHaveLength(2)
    expect(result.rows).toHaveLength(2)
    expect(result.rowTruncated).toBe(false)
    expect(result.columnTruncated).toBe(false)
  })

  it('spans a merged range and leaves out the cells under it', () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Title'], ['a', 'b', 'c']])
    sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }]

    const [title, data] = readXlsxPreviewData(XLSX, sheet).rows

    expect(title.cells).toEqual([
      expect.objectContaining({ text: 'Title', colSpan: 3, rowSpan: 1 }),
    ])
    expect(data.cells).toHaveLength(3)
  })

  it('clips a merge that runs past the last value to the grid', () => {
    const sheet = XLSX.utils.aoa_to_sheet([['Title'], ['a', 'b']])
    sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 5, c: 10 } }]

    const [title, data] = readXlsxPreviewData(XLSX, sheet).rows

    expect(title.cells).toEqual([expect.objectContaining({ colSpan: 2, rowSpan: 2 })])
    expect(data.cells).toEqual([])
  })

  it('caps rows and columns and flags the cut', () => {
    const rows = Array.from({ length: XLSX_MAX_ROWS + 5 }, (_, r) => [`r${r}`])
    rows[0] = Array.from({ length: XLSX_MAX_COLUMNS + 3 }, (_, c) => `c${c}`)

    const result = readXlsxPreviewData(XLSX, XLSX.utils.aoa_to_sheet(rows))

    expect(result.rows).toHaveLength(XLSX_MAX_ROWS)
    expect(result.columns).toHaveLength(XLSX_MAX_COLUMNS)
    expect(result.rowTruncated).toBe(true)
    expect(result.columnTruncated).toBe(true)
  })

  it('flags the cut for a long sheet read from a file, and not for a short one', () => {
    const long = Array.from({ length: XLSX_MAX_ROWS + 50 }, (_, r) => [`r${r}`])
    const short = Array.from({ length: XLSX_MAX_ROWS }, (_, r) => [`r${r}`])

    const longResult = readXlsxPreviewData(XLSX, roundTrip(XLSX.utils.aoa_to_sheet(long)))
    const shortResult = readXlsxPreviewData(XLSX, roundTrip(XLSX.utils.aoa_to_sheet(short)))

    expect(longResult.rows).toHaveLength(XLSX_MAX_ROWS)
    expect(longResult.rowTruncated).toBe(true)
    expect(shortResult.rows).toHaveLength(XLSX_MAX_ROWS)
    expect(shortResult.rowTruncated).toBe(false)
  })

  it('flags the cut for a sheet whose data starts below row 1', () => {
    const sheet = XLSX.utils.aoa_to_sheet(
      Array.from({ length: 1100 }, (_, r) => [`v${r}`]),
      { origin: 'C501' }
    )
    sheet['!ref'] = 'C501:C1600'

    const result = readXlsxPreviewData(XLSX, roundTrip(sheet))

    expect(result.rows[0].number).toBe(501)
    expect(result.rowTruncated).toBe(true)
  })

  it('skips a merge that overlaps an earlier one, keeping every row aligned', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['a1', 'b1', 'c1', 'd1'],
      ['a2', 'b2', '', 'd2'],
      ['a3', 'b3', '', 'd3'],
    ])
    sheet['!merges'] = [
      { s: { r: 0, c: 2 }, e: { r: 2, c: 2 } },
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
    ]

    const rows = readXlsxPreviewData(XLSX, sheet).rows

    expect(rows[0].cells.map((cell) => [cell.text, cell.colSpan, cell.rowSpan])).toEqual([
      ['a1', 1, 1],
      ['b1', 1, 1],
      ['c1', 1, 3],
      ['d1', 1, 1],
    ])
    expect(rows[1].cells.map((cell) => cell.column)).toEqual([0, 1, 3])
  })

  it('returns no rows for a sheet with no values', () => {
    const sheet = XLSX.utils.aoa_to_sheet([[]])
    sheet['!ref'] = 'A1:D20'

    expect(readXlsxPreviewData(XLSX, sheet).rows).toEqual([])
  })

  it("keeps the sheet's own column widths within bounds", () => {
    const sheet = XLSX.utils.aoa_to_sheet([['#', 'Question', 'Banner', 'Unsized']])
    sheet['!cols'] = [{ wpx: 20 }, { wpx: 365 }, { wpx: 2000 }]

    const widths = readXlsxPreviewData(XLSX, roundTrip(sheet)).columns.map((c) => c.width)

    expect(widths).toEqual([48, 365, 480, null])
  })

  it('marks numbers and dates for right alignment, not text', () => {
    const sheet = roundTrip(
      XLSX.utils.aoa_to_sheet([['label', 42, new Date(Date.UTC(2026, 0, 2))]], {
        cellDates: true,
      })
    )

    const [row] = readXlsxPreviewData(XLSX, sheet).rows

    expect(row.cells.map((cell) => cell.numeric)).toEqual([false, true, true])
  })
})
