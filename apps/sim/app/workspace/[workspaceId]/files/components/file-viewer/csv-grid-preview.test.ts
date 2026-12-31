import { parse } from 'csv-parse/sync'
import { describe, expect, it } from 'vitest'
import { CSV_PREVIEW_MAX_ROWS } from '@/lib/api/contracts/workspace-file-table'
import {
  csvPreviewGrid,
  readCsvPreviewRecords,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-grid-preview'
import {
  columnLabel,
  gridFromRecords,
  SHEET_GRID_MAX_COLUMNS,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid-data'

function texts(csv: string): string[][] {
  return csvPreviewGrid(readCsvPreviewRecords(parse, csv)).rows.map((row) =>
    row.cells.map((cell) => cell.text)
  )
}

describe('CSV preview grid', () => {
  it('keeps every column when the first line is a title', () => {
    expect(texts('Quarterly report\nname,qty,price\nx,1,2\n')).toEqual([
      ['Quarterly report', '', ''],
      ['name', 'qty', 'price'],
      ['x', '1', '2'],
    ])
  })

  it('keeps cells past the width of the first line', () => {
    expect(texts('a,b\n1,2,3,4\n')).toEqual([
      ['a', 'b', '', ''],
      ['1', '2', '3', '4'],
    ])
  })

  it('reads a quoted field that spans lines as one cell', () => {
    expect(texts('name,note\nx,"line1\nline2"\ny,z\n')).toEqual([
      ['name', 'note'],
      ['x', 'line1\nline2'],
      ['y', 'z'],
    ])
  })

  it('keeps every row after a field with text past its closing quote', () => {
    expect(texts('a,b\n"x"y,2\n3,4\n')).toEqual([
      ['a', 'b'],
      ['"x"y', '2'],
      ['3', '4'],
    ])
  })

  it('reads a quoted field that follows a space', () => {
    expect(texts('a, "b, c"\n')).toEqual([['a', 'b, c']])
  })

  it('sniffs the delimiter from the first line that is not blank', () => {
    expect(texts('\nname;qty\nx;1\n')).toEqual([
      ['name', 'qty'],
      ['x', '1'],
    ])
  })

  it('reads a semicolon file with its own delimiter', () => {
    expect(texts('name;qty\nx;1\n')).toEqual([
      ['name', 'qty'],
      ['x', '1'],
    ])
  })

  it('does not draw padded blank rows or columns past the last value', () => {
    expect(texts('a,b,,\n1,2,,\n,,,\n,,,\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
  })

  it('shows the same row cap as the xlsx grid and flags the cut', () => {
    const lines = Array.from({ length: CSV_PREVIEW_MAX_ROWS + 5 }, (_, i) => `row${i}`)

    const grid = csvPreviewGrid(readCsvPreviewRecords(parse, `${lines.join('\n')}\n`))

    expect(grid.rows).toHaveLength(CSV_PREVIEW_MAX_ROWS)
    expect(grid.rowTruncated).toBe(true)
  })

  it('shows a file exactly at the cap without flagging a cut', () => {
    const lines = Array.from({ length: CSV_PREVIEW_MAX_ROWS }, (_, i) => `row${i}`)

    const grid = csvPreviewGrid(readCsvPreviewRecords(parse, lines.join('\n')))

    expect(grid.rows).toHaveLength(CSV_PREVIEW_MAX_ROWS)
    expect(grid.rowTruncated).toBe(false)
  })

  it('flags the cut when the source already stopped early', () => {
    expect(csvPreviewGrid([['a']], true).rowTruncated).toBe(true)
  })

  it('keeps the spaces inside a quoted field', () => {
    expect(texts('a,"  padded  "\n')).toEqual([['a', '  padded  ']])
  })

  it('caps the grid width and says so', () => {
    const wide = [Array.from({ length: SHEET_GRID_MAX_COLUMNS + 3 }, (_, c) => `c${c}`)]

    const grid = gridFromRecords(wide)

    expect(grid.columns).toHaveLength(SHEET_GRID_MAX_COLUMNS)
    expect(grid.columnTruncated).toBe(true)
  })
})

describe('columnLabel', () => {
  it('names columns the way a spreadsheet does', () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnLabel)).toEqual([
      'A',
      'Z',
      'AA',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ])
  })
})
