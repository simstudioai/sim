'use client'

import { type ReactNode, useRef, useState } from 'react'
import { cn, scrollFadeAttributes, scrollFadeXClass, useScrollEdges } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'

/**
 * One row of an activity/audit log. `details`, when present, renders inside the
 * expandable bordered box below the row; omit it to make the row non-expandable.
 */
export interface ActivityLogEntry {
  id: string
  timestamp: ReactNode
  /** Leading badge conveying the action/status (typically a `Badge`). */
  event: ReactNode
  description: ReactNode
  actor: ReactNode
  details?: ReactNode
  /**
   * Row action (typically a `Chip`/`ChipLink`) in a trailing column after every
   * data column. The column appears as soon as any entry supplies one, and the
   * header reserves the same width so the Actor column stays aligned.
   */
  trailing?: ReactNode
}

/**
 * Event-column width presets, shared by the header and every row so the column
 * stays aligned: `wide` fits the audit log's long action badges; `compact` suits
 * short operation badges (Fork / Push / Rollback), returning the spare width to
 * the flexible description column.
 */
const EVENT_COLUMN_WIDTH_CLASS = {
  wide: 'w-[180px]',
  compact: 'w-[90px]',
} as const

type EventColumnWidth = keyof typeof EVENT_COLUMN_WIDTH_CLASS

/** Trailing row-action column, wide enough for a chip without wrapping its label. */
const TRAILING_COLUMN_WIDTH_CLASS = 'w-[100px]'

const ROW_CLASS = 'flex w-full items-center gap-3 p-2 text-left'

function ActivityLogRow({
  entry,
  eventColumn,
  hasTrailingColumn,
}: {
  entry: ActivityLogEntry
  eventColumn: EventColumnWidth
  hasTrailingColumn: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const expandable = entry.details != null

  const cells = (
    <>
      <span className='w-[160px] shrink-0 text-caption text-[var(--text-muted)]'>
        {entry.timestamp}
      </span>
      <span className={cn(EVENT_COLUMN_WIDTH_CLASS[eventColumn], 'shrink-0')}>{entry.event}</span>
      <span className='min-w-0 flex-1 text-sm text-[var(--text-primary)]'>
        {typeof entry.description === 'string' ? (
          <FloatingOverflowText label={entry.description} className='block' />
        ) : (
          entry.description
        )}
      </span>
      <span className='flex w-[160px] shrink-0 items-center justify-end gap-2 text-caption text-[var(--text-muted)]'>
        {typeof entry.actor === 'string' ? (
          <FloatingOverflowText label={entry.actor} className='block' />
        ) : (
          <span className='min-w-0 truncate'>{entry.actor}</span>
        )}
        {expandable && (
          <ChevronDown
            className={cn(
              'size-[14px] shrink-0 text-[var(--text-icon)] transition-transform',
              expanded && 'rotate-180'
            )}
          />
        )}
      </span>
    </>
  )

  return (
    <div
      className={cn(
        'rounded-md transition-colors',
        expandable && !expanded && 'hover-hover:bg-[var(--surface-hover)]',
        expanded && 'bg-[var(--surface-active)]'
      )}
    >
      {/*
        The trailing action is a SIBLING of the expand button, never a child: a link
        or button nested inside another button is invalid, and the inner control's
        click would toggle the row on its way up.
      */}
      <div className={cn('flex items-center', hasTrailingColumn && 'gap-3 pr-2')}>
        {expandable ? (
          <button
            type='button'
            aria-expanded={expanded}
            className={cn(ROW_CLASS, 'min-w-0 flex-1', hasTrailingColumn && 'pr-0')}
            onClick={() => setExpanded(!expanded)}
          >
            {cells}
          </button>
        ) : (
          // A row with nothing to expand is inert content, not a disabled control:
          // browsers suppress pointer events over a disabled button AND its
          // descendants, which would swallow the hover tooltips inside the cells.
          <div className={cn(ROW_CLASS, 'min-w-0 flex-1', hasTrailingColumn && 'pr-0')}>
            {cells}
          </div>
        )}
        {hasTrailingColumn && (
          <span
            className={cn(TRAILING_COLUMN_WIDTH_CLASS, 'flex shrink-0 items-center justify-end')}
          >
            {entry.trailing}
          </span>
        )}
      </div>
      {expandable && expanded && (
        <div className='px-2 pb-2'>
          <div className='flex flex-col gap-2 rounded-md bg-[var(--surface-5)] p-2 text-sm'>
            {entry.details}
          </div>
        </div>
      )}
    </div>
  )
}

export interface ActivityLogProps {
  entries: ActivityLogEntry[]
  /** Header label for the badge column. */
  eventLabel?: string
  /** Header label for the wide middle column. */
  descriptionLabel?: string
  /** Badge-column width preset; use `compact` when every badge is a short word. Defaults to `wide`. */
  eventColumn?: EventColumnWidth
  /** Rendered below the header when there are no entries (the header stays visible). */
  emptyState?: ReactNode
  /** Rendered after the rows (e.g. a "Load more" control). */
  footer?: ReactNode
}

/**
 * Canonical expandable activity/audit-log table: a four-column header
 * (Timestamp / event / description / Actor) over rows that expand to a tinted
 * detail box. Shared by the enterprise audit log and the fork Activity view so
 * both read identically — callers own data fetching and map their rows to
 * {@link ActivityLogEntry}.
 */
export function ActivityLog({
  entries,
  eventLabel = 'Event',
  descriptionLabel = 'Description',
  eventColumn = 'wide',
  emptyState,
  footer,
}: ActivityLogProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scrollRef, { axis: 'x' })
  const hasTrailingColumn = entries.some((entry) => entry.trailing != null)

  return (
    <div className='min-w-0'>
      <div
        ref={scrollRef}
        className={cn('overflow-x-auto', scrollFadeXClass)}
        {...scrollFadeAttributes(edges)}
      >
        <div
          className={cn(
            'flex flex-col md:min-w-0',
            hasTrailingColumn ? 'min-w-[800px]' : 'min-w-[700px]'
          )}
        >
          <div className='flex items-center gap-3 px-2 pb-1 text-caption text-[var(--text-muted)]'>
            <span className='w-[160px] shrink-0'>Timestamp</span>
            <span className={cn(EVENT_COLUMN_WIDTH_CLASS[eventColumn], 'shrink-0')}>
              {eventLabel}
            </span>
            <span className='min-w-0 flex-1'>{descriptionLabel}</span>
            <span className='w-[160px] shrink-0 text-right'>Actor</span>
            {/* Row actions carry no header, but the column must still be reserved
            here or every label above would sit left of the data below it. */}
            {hasTrailingColumn && (
              <span className={cn(TRAILING_COLUMN_WIDTH_CLASS, 'shrink-0')} aria-hidden />
            )}
          </div>

          {entries.length > 0 && (
            <div className='flex flex-col gap-0.5'>
              {entries.map((entry) => (
                <ActivityLogRow
                  key={entry.id}
                  entry={entry}
                  eventColumn={eventColumn}
                  hasTrailingColumn={hasTrailingColumn}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      {entries.length > 0 && footer && <div className='mt-0.5'>{footer}</div>}
      {entries.length === 0 && emptyState}
    </div>
  )
}
