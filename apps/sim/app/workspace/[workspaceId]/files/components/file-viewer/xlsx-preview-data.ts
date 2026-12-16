import type { CellObject, Range, WorkBook, WorkSheet } from 'xlsx'
import {
  normalizeSheetDisplayText,
  SHEET_DISPLAY_READ_OPTIONS,
} from '@/lib/file-parsers/sheet-display-text'

export const XLSX_MAX_ROWS = 1_000
export const XLSX_MAX_COLUMNS = 200

/** Bounds for a sheet's own column width, so a near-zero or banner-wide column stays readable. */
const MIN_COLUMN_WIDTH_PX = 48
const MAX_COLUMN_WIDTH_PX = 480

interface XlsxModule {
  read: typeof import('xlsx').read
  utils: Pick<
    typeof import('xlsx').utils,
    'decode_cell' | 'decode_range' | 'encode_cell' | 'encode_col' | 'format_cell'
  >
}

/**
 * Reads a workbook for preview with the options that make its cells carry
 * display text: without `cellDates` a date arrives as a bare serial and
 * without `cellNF` no cell has a format, so every rendered `w` would be
 * overwritten as a General number. `cellStyles` is what fills `!cols`, the
 * column widths the grid copies from the sheet.
 *
 * `cellStyles` also makes every formatted empty cell an object, and a sheet
 * formatted far past its data holds millions of them, so `sheetRows` stops the
 * parse one row past what the grid can show. It counts from row 1, not from
 * the sheet's first row, and a value in that last row is how the preview knows
 * the sheet goes on; a sheet whose only later values sit past a blank row
 * 1,001 is cut without that notice.
 */
export function readXlsxWorkbook(XLSX: XlsxModule, data: ArrayBuffer): WorkBook {
  return XLSX.read(new Uint8Array(data), {
    type: 'array',
    ...SHEET_DISPLAY_READ_OPTIONS,
    cellStyles: true,
    sheetRows: XLSX_MAX_ROWS + 1,
  })
}

interface XlsxPreviewColumn {
  /** The column letter shown in the grid header, such as `A` or `AB`. */
  label: string
  /** The sheet's own width for the column in pixels, or `null` to size it to its content. */
  width: number | null
}

interface XlsxPreviewCell {
  /** Index into {@link XlsxPreviewData.columns}. */
  column: number
  text: string
  colSpan: number
  rowSpan: number
  /** Numbers and dates, which a spreadsheet aligns to the right. */
  numeric: boolean
}

interface XlsxPreviewRow {
  /** The 1-based row number shown in the grid's left gutter. */
  number: number
  /** Cells in column order; a cell under a merge is left out. */
  cells: XlsxPreviewCell[]
}

export interface XlsxPreviewData {
  columns: XlsxPreviewColumn[]
  rows: XlsxPreviewRow[]
  rowTruncated: boolean
  columnTruncated: boolean
}

function hasValue(cell: CellObject | undefined): cell is CellObject {
  return cell !== undefined && cell.t !== 'z' && cell.v !== undefined && cell.v !== ''
}

/**
 * The last row and column that hold a value. A sheet's saved range (`!ref`)
 * often runs far past its data because formatting once reached there, so the
 * grid sizes itself from the cells instead.
 */
function findUsedExtent(
  XLSX: XlsxModule,
  sheet: WorkSheet,
  start: Range['s']
): { lastRow: number; lastColumn: number } | null {
  let lastRow = -1
  let lastColumn = -1
  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!') || !hasValue(sheet[address] as CellObject | undefined)) continue
    const { r, c } = XLSX.utils.decode_cell(address)
    if (r < start.r || c < start.c) continue
    lastRow = Math.max(lastRow, r)
    lastColumn = Math.max(lastColumn, c)
  }
  return lastRow < 0 ? null : { lastRow, lastColumn }
}

function columnWidth(sheet: WorkSheet, column: number): number | null {
  const pixels = sheet['!cols']?.[column]?.wpx
  if (!pixels) return null
  return Math.min(MAX_COLUMN_WIDTH_PX, Math.max(MIN_COLUMN_WIDTH_PX, Math.round(pixels)))
}

/**
 * Lays a worksheet out as the grid a spreadsheet app shows: column letters
 * across the top, row numbers down the side, merged ranges spanning their
 * cells, and nothing past the last value. Row 1 is data, not a header: many
 * sheets open with a title, and reading it as the header row would hide every
 * column the title does not reach.
 */
export function readXlsxPreviewData(XLSX: XlsxModule, sheet: WorkSheet): XlsxPreviewData {
  const start = XLSX.utils.decode_range(sheet['!ref'] || 'A1').s
  const used = findUsedExtent(XLSX, sheet, start)
  if (!used) return { columns: [], rows: [], rowTruncated: false, columnTruncated: false }

  const lastRow = Math.min(used.lastRow, start.r + XLSX_MAX_ROWS - 1)
  const lastColumn = Math.min(used.lastColumn, start.c + XLSX_MAX_COLUMNS - 1)

  /**
   * Shown as the text a user sees in Excel: a sheet read through
   * {@link readXlsxWorkbook} formats a date as ISO text and a percentage as
   * `20%` rather than a serial and `0.2`.
   */
  normalizeSheetDisplayText(sheet, { s: start, e: { r: lastRow, c: lastColumn } }, XLSX.utils)

  const width = lastColumn - start.c + 1
  const indexOf = (r: number, c: number) => (r - start.r) * width + (c - start.c)
  const spans = new Map<number, { colSpan: number; rowSpan: number }>()
  /** Cells under a merge. Excel never writes overlapping merges, so one that overlaps is skipped. */
  const covered = new Uint8Array((lastRow - start.r + 1) * width)
  const overlapsTaken = (top: number, left: number, bottom: number, right: number) => {
    for (let r = top; r <= bottom; r++) {
      for (let c = left; c <= right; c++) {
        const index = indexOf(r, c)
        if (covered[index] || spans.has(index)) return true
      }
    }
    return false
  }
  for (const { s, e } of sheet['!merges'] ?? []) {
    if (s.r < start.r || s.c < start.c || s.r > lastRow || s.c > lastColumn) continue
    const endRow = Math.min(e.r, lastRow)
    const endColumn = Math.min(e.c, lastColumn)
    if (overlapsTaken(s.r, s.c, endRow, endColumn)) continue
    const anchor = indexOf(s.r, s.c)
    spans.set(anchor, { colSpan: endColumn - s.c + 1, rowSpan: endRow - s.r + 1 })
    for (let r = s.r; r <= endRow; r++) {
      for (let c = s.c; c <= endColumn; c++) {
        if (r !== s.r || c !== s.c) covered[indexOf(r, c)] = 1
      }
    }
  }

  const columns: XlsxPreviewColumn[] = []
  for (let c = start.c; c <= lastColumn; c++) {
    columns.push({ label: XLSX.utils.encode_col(c), width: columnWidth(sheet, c) })
  }

  const rows: XlsxPreviewRow[] = []
  for (let r = start.r; r <= lastRow; r++) {
    const cells: XlsxPreviewCell[] = []
    for (let c = start.c; c <= lastColumn; c++) {
      const index = indexOf(r, c)
      if (covered[index]) continue
      const cell: CellObject | undefined = sheet[XLSX.utils.encode_cell({ r, c })]
      const span = spans.get(index)
      cells.push({
        column: c - start.c,
        text: hasValue(cell) ? XLSX.utils.format_cell(cell) : '',
        colSpan: span?.colSpan ?? 1,
        rowSpan: span?.rowSpan ?? 1,
        numeric: cell?.t === 'n' || cell?.t === 'd',
      })
    }
    rows.push({ number: r + 1, cells })
  }

  return {
    columns,
    rows,
    // The parse stops one row past the cap, so a value in that row means the sheet goes on.
    rowTruncated: used.lastRow > lastRow || used.lastRow >= XLSX_MAX_ROWS,
    columnTruncated: used.lastColumn > lastColumn,
  }
}
