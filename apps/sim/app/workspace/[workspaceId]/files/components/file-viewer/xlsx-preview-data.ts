import type { CellObject, Range, WorkBook, WorkSheet } from 'xlsx'
import {
  normalizeSheetDisplayText,
  SHEET_DISPLAY_READ_OPTIONS,
} from '@/lib/file-parsers/sheet-display-text'
import {
  columnLabel,
  SHEET_GRID_MAX_COLUMNS,
  type SheetGridCell,
  type SheetGridData,
  type SheetGridRow,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid-data'

export const XLSX_MAX_ROWS = 1_000

interface XlsxModule {
  read: typeof import('xlsx').read
  utils: Pick<typeof import('xlsx').utils, 'decode_cell' | 'encode_cell' | 'format_cell'>
}

/**
 * Reads a workbook for preview with the options that make its cells carry
 * display text: without `cellDates` a date arrives as a bare serial and
 * without `cellNF` no cell has a format, so every rendered `w` would be
 * overwritten as a General number. Only the given sheet is parsed, since the
 * other sheets of a workbook can hold far more cells than the one on screen;
 * the sheet names and visibility are always read.
 */
export function readXlsxWorkbook(
  XLSX: XlsxModule,
  data: ArrayBuffer,
  sheet: number | string = 0
): WorkBook {
  return XLSX.read(new Uint8Array(data), {
    type: 'array',
    sheets: sheet,
    ...SHEET_DISPLAY_READ_OPTIONS,
  })
}

/** The sheets a spreadsheet app shows tabs for. Excel refuses to hide every sheet of a workbook. */
export function visibleSheetNames({ SheetNames, Workbook }: WorkBook): string[] {
  const visible = SheetNames.filter((_, index) => !Workbook?.Sheets?.[index]?.Hidden)
  return visible.length > 0 ? visible : SheetNames
}

export interface XlsxPreviewData extends SheetGridData {
  rowTruncated: boolean
  columnTruncated: boolean
}

const EMPTY_SHEET: XlsxPreviewData = {
  columns: [],
  rows: [],
  rowTruncated: false,
  columnTruncated: false,
}

interface XlsxPreview {
  sheetNames: string[]
  sheet: XlsxPreviewData
}

/**
 * The tabs a workbook shows and the grid of one of them, the first shown when
 * none is named. A workbook whose first sheet is hidden is read twice.
 */
export function readXlsxPreview(
  XLSX: XlsxModule,
  data: ArrayBuffer,
  sheetName?: string
): XlsxPreview {
  let workbook = readXlsxWorkbook(XLSX, data, sheetName ?? 0)
  const sheetNames = visibleSheetNames(workbook)
  const name = sheetName ?? sheetNames[0]
  if (name !== undefined && !workbook.Sheets[name]) {
    workbook = readXlsxWorkbook(XLSX, data, name)
  }
  const sheet = name === undefined ? undefined : workbook.Sheets[name]
  return { sheetNames, sheet: sheet ? readXlsxPreviewData(XLSX, sheet) : EMPTY_SHEET }
}

function hasValue(cell: CellObject | undefined): cell is CellObject {
  return cell !== undefined && cell.v !== undefined && cell.v !== ''
}

/**
 * The range from the first value to the last. A sheet's saved range (`!ref`)
 * often runs far past its data because formatting once reached there, so the
 * grid sizes itself from the cells instead.
 */
function findUsedRange(XLSX: XlsxModule, sheet: WorkSheet): Range | null {
  let range: Range | null = null
  for (const address of Object.keys(sheet)) {
    if (address.startsWith('!')) continue
    const cell: CellObject | undefined = sheet[address]
    if (!hasValue(cell)) continue
    const { r, c } = XLSX.utils.decode_cell(address)
    range ??= { s: { r, c }, e: { r, c } }
    range.s.r = Math.min(range.s.r, r)
    range.s.c = Math.min(range.s.c, c)
    range.e.r = Math.max(range.e.r, r)
    range.e.c = Math.max(range.e.c, c)
  }
  return range
}

/**
 * Lays a worksheet out as the grid a spreadsheet app shows: column letters
 * across the top, row numbers down the side, merged ranges spanning their
 * cells, and nothing past the last value. Row 1 is data, not a header: many
 * sheets open with a title, and reading it as the header row would hide every
 * column the title does not reach.
 */
export function readXlsxPreviewData(XLSX: XlsxModule, sheet: WorkSheet): XlsxPreviewData {
  const used = findUsedRange(XLSX, sheet)
  if (!used) return EMPTY_SHEET

  const start = used.s
  const lastRow = Math.min(used.e.r, start.r + XLSX_MAX_ROWS - 1)
  const lastColumn = Math.min(used.e.c, start.c + SHEET_GRID_MAX_COLUMNS - 1)

  /**
   * Shown as the text a user sees in Excel: a sheet read through
   * {@link readXlsxWorkbook} formats a date as its format asks and a percentage
   * as `20%` rather than a serial and `0.2`.
   */
  normalizeSheetDisplayText(sheet, { s: start, e: { r: lastRow, c: lastColumn } }, XLSX.utils, {
    dates: 'formatted',
  })

  const columnCount = lastColumn - start.c + 1
  const indexOf = (r: number, c: number) => (r - start.r) * columnCount + (c - start.c)
  const spans = new Map<number, { colSpan: number; rowSpan: number }>()
  /** Cells under a merge. Excel never writes overlapping merges, so one that overlaps is skipped. */
  const covered = new Uint8Array((lastRow - start.r + 1) * columnCount)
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

  const columns: string[] = []
  for (let c = start.c; c <= lastColumn; c++) columns.push(columnLabel(c))

  const rows: SheetGridRow[] = []
  for (let r = start.r; r <= lastRow; r++) {
    const cells: SheetGridCell[] = []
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
    rowTruncated: used.e.r > lastRow,
    columnTruncated: used.e.c > lastColumn,
  }
}
