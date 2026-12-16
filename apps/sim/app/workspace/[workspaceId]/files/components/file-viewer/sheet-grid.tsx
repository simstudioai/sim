'use client'

import { memo } from 'react'
import { cn } from '@sim/emcn'
import type { XlsxPreviewData } from '@/app/workspace/[workspaceId]/files/components/file-viewer/xlsx-preview-data'

const GRID_LINE = 'border-[var(--border)] border-r border-b'
const GUTTER =
  'bg-[var(--surface-4)] px-2 text-center align-middle font-normal text-[var(--text-muted)] text-caption'
const CELL = cn(GRID_LINE, 'h-[28px] px-2 py-1 align-top')
const NUMERIC_CELL = cn(CELL, 'text-right')
const CELL_TEXT = 'whitespace-pre-wrap [overflow-wrap:anywhere]'
const CONTENT_SIZED_TEXT = cn(CELL_TEXT, 'max-w-[320px]')
const COLUMN_SIZED_TEXT = cn(CELL_TEXT, 'w-0 min-w-full')

/**
 * A worksheet drawn the way a spreadsheet app draws it: column letters across
 * the top and row numbers down the side, both pinned while the grid scrolls.
 *
 * Column width comes from the letter header alone. A column the sheet gives a
 * width keeps it; any other column sizes to its content between 80px and
 * 320px. A merged cell, and every cell of a column with a sheet width, wraps
 * inside a zero-width box so its text can never widen the column.
 */
export const SheetGrid = memo(function SheetGrid({
  columns,
  rows,
}: Pick<XlsxPreviewData, 'columns' | 'rows'>) {
  return (
    <table className='w-max min-w-full border-separate border-spacing-0 text-[var(--text-primary)] text-small'>
      <thead>
        <tr>
          <td className={cn(GRID_LINE, GUTTER, 'sticky top-0 left-0 z-20 h-[24px] min-w-[44px]')} />
          {columns.map((column) => (
            <th
              key={column.label}
              scope='col'
              className={cn(
                GRID_LINE,
                GUTTER,
                'sticky top-0 z-10 h-[24px]',
                column.width === null && 'min-w-[80px]'
              )}
            >
              {column.width === null ? (
                column.label
              ) : (
                <div style={{ width: column.width }}>{column.label}</div>
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.number}>
            <th scope='row' className={cn(GRID_LINE, GUTTER, 'sticky left-0 z-10 h-[28px]')}>
              {row.number}
            </th>
            {row.cells.map((cell) => {
              const contentSized = cell.colSpan === 1 && columns[cell.column]?.width === null
              return (
                <td
                  key={cell.column}
                  colSpan={cell.colSpan}
                  rowSpan={cell.rowSpan}
                  className={cell.numeric ? NUMERIC_CELL : CELL}
                >
                  <div dir='auto' className={contentSized ? CONTENT_SIZED_TEXT : COLUMN_SIZED_TEXT}>
                    {cell.text}
                  </div>
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
})
