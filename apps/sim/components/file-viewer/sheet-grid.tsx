'use client'

import { memo, useEffect } from 'react'
import { PreviewEmpty } from '@/components/file-viewer/preview-shared'
import styles from '@/components/file-viewer/sheet-grid.module.css'
import type { SheetGridData } from '@/components/file-viewer/sheet-grid-data'
import { useHorizontalWheelScroll } from '@/components/file-viewer/use-horizontal-wheel-scroll'
import { toast } from '@/lib/toast/sink'

interface SheetGridProps {
  data: SheetGridData
}

interface SheetGridPreviewProps {
  data: SheetGridData
  /** That the grid stops at a cap, a notification for as long as the grid is open. */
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

/** The tabular preview shared by spreadsheets and CSV files, or the empty state of one without values. */
export function SheetGridPreview({ data, notice }: SheetGridPreviewProps) {
  const scrollRef = useHorizontalWheelScroll()
  useEffect(() => {
    if (!notice) return
    const id = toast.warning(notice, {
      description: 'Download the file to view all of its data.',
      duration: 0,
    })
    return () => toast.dismiss(id)
  }, [notice])
  if (data.rows.length === 0) return <PreviewEmpty title='No data to display' />
  return (
    <div ref={scrollRef} className={styles.frame}>
      <SheetGrid data={data} />
    </div>
  )
}
