'use client'

import type { ReactNode } from 'react'
import { cn, Loader } from '@sim/emcn-legacy'
import {
  type MeetingColumn,
  type MeetingColumnId,
  meetingGridColumns,
} from '@/app/(site)/o/[organizationId]/meetings/columns'
import { useLoadMoreSentinel } from '@/app/(site)/o/[organizationId]/meetings/components/use-load-more-sentinel'

export interface MeetingRow {
  id: string
  cells: Partial<Record<MeetingColumnId, ReactNode>>
}

interface MeetingsTableProps {
  columns: readonly MeetingColumn[]
  rows: readonly MeetingRow[]
  onRowClick?: (rowId: string) => void
  onLoadMore?: () => void
  hasMore?: boolean
  isLoadingMore?: boolean
  loadMoreFailed?: boolean
  /** Shown in place of rows when there are none. */
  emptyState?: ReactNode
}

/** The meetings list: a header row of columns, then a row per meeting, read a page at a time. */
export function MeetingsTable({
  columns,
  rows,
  onRowClick,
  onLoadMore,
  hasMore = false,
  isLoadingMore = false,
  loadMoreFailed = false,
  emptyState,
}: MeetingsTableProps) {
  const gridTemplateColumns = meetingGridColumns(columns)
  const loadMoreRef = useLoadMoreSentinel({
    onLoadMore: () => onLoadMore?.(),
    enabled: Boolean(onLoadMore) && hasMore && !isLoadingMore,
    waitForReentry: loadMoreFailed,
  })
  return (
    <div role='table' className='flex min-h-0 flex-1 flex-col overflow-y-auto'>
      <div
        role='row'
        className='sticky top-0 grid shrink-0 gap-4 border-[var(--border)] border-b bg-[var(--bg)] px-4 py-2 text-[var(--text-muted)] text-small'
        style={{ gridTemplateColumns }}
      >
        {columns.map((column) => (
          <span key={column.id} role='columnheader' className='truncate'>
            {column.header}
          </span>
        ))}
      </div>
      {rows.length === 0
        ? emptyState
        : rows.map((row) => (
            <div
              key={row.id}
              role='row'
              tabIndex={onRowClick ? -1 : undefined}
              className={cn(
                'grid shrink-0 items-center gap-4 border-[var(--border)] border-b px-4 py-2 text-[var(--text-body)] text-sm',
                onRowClick && 'cursor-pointer hover:bg-[var(--surface-hover)]'
              )}
              style={{ gridTemplateColumns }}
              onClick={onRowClick ? () => onRowClick(row.id) : undefined}
            >
              {columns.map((column) => (
                <div key={column.id} role='cell' className='flex min-w-0 items-center gap-2'>
                  {row.cells[column.id]}
                </div>
              ))}
            </div>
          ))}
      <div ref={loadMoreRef} className='flex min-h-px items-center justify-center'>
        {isLoadingMore && <Loader className='my-3 size-[16px]' animate />}
      </div>
    </div>
  )
}
