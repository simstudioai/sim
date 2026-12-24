import { formatCount } from '@sim/utils/formatting'
/** The widest grid a tabular preview draws; wider files say so in a notice. */
export const SHEET_GRID_MAX_COLUMNS = 200

export interface SheetGridCell {
  /** Index into {@link SheetGridData.columns}. */
  column: number
  text: string
  colSpan: number
  rowSpan: number
  /** Numbers and dates, which a spreadsheet aligns to the right. */
  numeric: boolean
}

export interface SheetGridRow {
  /** The 1-based row number shown in the grid's left gutter. */
  number: number
  /** Cells in column order; a cell under a merge is left out. */
  cells: SheetGridCell[]
}

export interface SheetGridData {
  /** Column letters, such as `A` or `AB`, from the sheet's first column. */
  columns: string[]
  rows: SheetGridRow[]
}

/**
 * The notice below a grid cut short at a cap, such as "Showing the first 1,000
 * rows. Download the file to see the rest.", or `undefined` when nothing was
 * cut.
 */
export function truncationNotice({
  rows,
  columns,
  rowTruncated,
  columnTruncated,
}: SheetGridData & { rowTruncated: boolean; columnTruncated: boolean }): string | undefined {
  if (!rowTruncated && !columnTruncated) return undefined
  const shown = [
    rowTruncated && `${formatCount(rows.length)} rows`,
    columnTruncated && `${formatCount(columns.length)} columns`,
  ].filter(Boolean)
  return `Showing the first ${shown.join(' and ')}. Download the file to see the rest.`
}

/** The spreadsheet letter for a 0-based column index: 0 is `A`, 25 is `Z`, 26 is `AA`. */
export function columnLabel(index: number): string {
  let label = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label
  }
  return label
}

/**
 * Lays plain records, such as a parsed CSV, out as a sheet grid. Row 1 is
 * data, not a header, and the grid is as wide as the widest row, so a file
 * that opens with a title line keeps every column. Rows and columns past the
 * last value, or holding only spaces, are not drawn.
 */
export function gridFromRecords(records: string[][]): SheetGridData & { columnTruncated: boolean } {
  let lastRow = -1
  let lastColumn = -1
  records.forEach((record, r) => {
    record.forEach((value, c) => {
      if (value.trim() === '') return
      lastRow = r
      lastColumn = Math.max(lastColumn, c)
    })
  })

  const columnCount = Math.min(lastColumn + 1, SHEET_GRID_MAX_COLUMNS)
  const columns = Array.from({ length: columnCount }, (_, c) => columnLabel(c))
  const rows = records.slice(0, lastRow + 1).map((record, r) => ({
    number: r + 1,
    cells: columns.map((_, c) => ({
      column: c,
      text: record[c] ?? '',
      colSpan: 1,
      rowSpan: 1,
      numeric: false,
    })),
  }))

  return { columns, rows, columnTruncated: lastColumn + 1 > columnCount }
}
