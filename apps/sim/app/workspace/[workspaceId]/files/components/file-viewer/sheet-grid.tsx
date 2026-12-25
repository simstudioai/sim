'use client'

import { memo } from 'react'
import { cn } from '@sim/emcn'
import { PreviewEmpty } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import type { SheetGridData } from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid-data'
import { useHorizontalWheelScroll } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-horizontal-wheel-scroll'

const GRID_LINE = 'border-[var(--border)] border-r border-b'
const GUTTER =
  'select-none bg-[var(--surface-4)] px-2 text-center align-middle text-[var(--text-muted)] text-caption'
const CELL = cn(GRID_LINE, 'h-[28px] px-2 py-1 align-top')
const NUMERIC_CELL = cn(CELL, 'text-right')
const CELL_TEXT = 'inline-block whitespace-pre-wrap [overflow-wrap:anywhere]'
const SINGLE_CELL_TEXT = cn(CELL_TEXT, 'max-w-[480px]')
const MERGED_CELL_TEXT = cn(CELL_TEXT, 'w-0 min-w-full')

interface SheetGridProps {
  data: SheetGridData
}

interface SheetGridPreviewProps {
  data: SheetGridData
  /** Pinned below the grid, for example to say that the grid stops at a cap. */
  notice?: string
}

/**
 * A sheet drawn the way a spreadsheet app draws it: column letters across the
 * top and row numbers down the side, both pinned while the grid scrolls.
 *
 * Each column sizes to its content between 80px and 480px, so a long value
 * wraps instead of pushing every other column off screen. A cell merged across
 * columns wraps inside a zero-width box, so a title over several columns never
 * widens them. Text is inline so that copied cells are separated by tabs, and
 * the letters and numbers around the cells are left out of the copy.
 */
const SheetGrid = memo(function SheetGrid({ data: { columns, rows } }: SheetGridProps) {
  return (
    <table className='w-max border-separate border-spacing-0 text-control text-[var(--text-primary)]'>
      <thead>
        <tr>
          <td className={cn(GRID_LINE, GUTTER, 'sticky top-0 left-0 z-20 h-[24px] min-w-[44px]')} />
          {columns.map((label) => (
            <th
              key={label}
              scope='col'
              className={cn(GRID_LINE, GUTTER, 'sticky top-0 z-10 h-[24px] min-w-[80px]')}
            >
              {label}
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
            {row.cells.map((cell) => (
              <td
                key={cell.column}
                dir='auto'
                colSpan={cell.colSpan}
                rowSpan={cell.rowSpan}
                className={cell.numeric ? NUMERIC_CELL : CELL}
              >
                <div className={cell.colSpan > 1 ? MERGED_CELL_TEXT : SINGLE_CELL_TEXT}>
                  {cell.text}
                </div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
})

/**
 * The tabular preview shared by spreadsheets and CSV files: the scrolling
 * grid, or the empty state when the file holds no values, with an optional
 * notice below it.
 */
export function SheetGridPreview({ data, notice }: SheetGridPreviewProps) {
  const scrollRef = useHorizontalWheelScroll()
  return (
    <>
      {data.rows.length === 0 ? (
        <PreviewEmpty />
      ) : (
        <div ref={scrollRef} className='min-h-0 flex-1 overflow-auto'>
          <SheetGrid data={data} />
        </div>
      )}
      {notice && (
        <p className='shrink-0 border-t border-[var(--border)] px-3 py-2 text-center text-caption text-[var(--text-muted)]'>
          {notice}
        </p>
      )}
    </>
  )
}
