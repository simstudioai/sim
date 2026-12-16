'use client'

import { memo } from 'react'
import { EmptyState } from '@sim/emcn/empty-state'
import styles from '@/components/file-viewer/sheet-grid.module.css'
import type { SheetGridData } from '@/components/file-viewer/sheet-grid-data'
import { useHorizontalWheelScroll } from '@/components/file-viewer/use-horizontal-wheel-scroll'

interface SheetGridProps {
  data: SheetGridData
}

interface SheetGridPreviewProps {
  data: SheetGridData
  /** Pinned below the grid, for example to say that the grid stops at a cap. */
  notice?: string
}

/**
 * A sheet drawn the way a spreadsheet app draws it: column letters across the top and row numbers
 * down the side, both pinned while the grid scrolls. Each column sizes to its content up to a cap,
 * so a long value wraps instead of pushing every other column off screen.
 */
const SheetGrid = memo(function SheetGrid({ data: { columns, rows } }: SheetGridProps) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <td className={styles.corner} />
          {columns.map((label) => (
            <th key={label} scope='col' className={styles.column}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.number}>
            <th scope='row' className={styles.gutter}>
              {row.number}
            </th>
            {row.cells.map((cell) => (
              <td
                key={cell.column}
                colSpan={cell.colSpan}
                rowSpan={cell.rowSpan}
                className={styles.cell}
                data-numeric={cell.numeric || undefined}
              >
                <div dir='auto' className={styles.text} data-merged={cell.colSpan > 1 || undefined}>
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
 * The tabular preview shared by spreadsheets and CSV files: the scrolling grid, or the empty state
 * when the file holds no values, with an optional notice below it.
 */
export function SheetGridPreview({ data, notice }: SheetGridPreviewProps) {
  const scrollRef = useHorizontalWheelScroll()
  return (
    <div className={styles.preview}>
      {data.rows.length === 0 ? (
        <EmptyState title='No data to display' />
      ) : (
        <div ref={scrollRef} className={styles.frame}>
          <SheetGrid data={data} />
        </div>
      )}
      {notice && (
        <p className={styles.note} data-type='T052'>
          {notice}
        </p>
      )}
    </div>
  )
}
