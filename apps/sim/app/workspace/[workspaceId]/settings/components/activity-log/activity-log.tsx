'use client'

import { type ReactNode, useState } from 'react'
import { activityListClass, cn } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import { FloatingOverflowText } from '@/app/workspace/[workspaceId]/components/resource/components/floating-overflow-text'

/**
 * One row of an activity/audit log. `details`, when present, renders inside the
 * expandable box below the row; omit it to make the row non-expandable.
 */
export interface ActivityLogEntry {
  id: string
  timestamp: ReactNode
  /** The action or status, typically a `Badge`, on the row's right. */
  event: ReactNode
  description: ReactNode
  /** Who acted, or a self-describing measure such as `12 credits`, before the timestamp. */
  actor?: ReactNode
  details?: ReactNode
  /**
   * Row action (typically a `Chip`/`ChipLink`) after the event. Rendered beside the
   * expand control, never inside it, so its click never toggles the row.
   */
  trailing?: ReactNode
}

const ROW_CLASS = 'flex w-full min-w-0 items-center gap-3 p-2 text-left'

function ActivityLogRow({ entry }: { entry: ActivityLogEntry }) {
  const [expanded, setExpanded] = useState(false)
  const expandable = entry.details != null
  const hasTrailing = entry.trailing != null

  const cells = (
    <>
      <span className='grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-0.5'>
        <span className='min-w-0 text-control text-[var(--text-primary)]'>
          {typeof entry.description === 'string' ? (
            <FloatingOverflowText label={entry.description} className='block' />
          ) : (
            entry.description
          )}
        </span>
        <span className='flex min-w-0 items-center gap-1.5 text-caption leading-4.5 text-[var(--text-muted)]'>
          {entry.actor != null && (
            <>
              {typeof entry.actor === 'string' ? (
                <FloatingOverflowText label={entry.actor} className='block' />
              ) : (
                <span className='min-w-0 truncate'>{entry.actor}</span>
              )}
              <span aria-hidden>·</span>
            </>
          )}
          <span className='shrink-0 whitespace-nowrap'>{entry.timestamp}</span>
        </span>
      </span>
      <span className='flex max-w-[45%] shrink-0 items-center justify-end'>{entry.event}</span>
      {expandable && (
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 text-[var(--text-icon)] transition-transform',
            expanded && 'rotate-180'
          )}
        />
      )}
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
      <div className={cn('flex items-center', hasTrailing && 'gap-3 pr-2')}>
        {expandable ? (
          <button
            type='button'
            aria-expanded={expanded}
            className={cn(ROW_CLASS, 'flex-1', hasTrailing && 'pr-0')}
            onClick={() => setExpanded(!expanded)}
          >
            {cells}
          </button>
        ) : (
          // A row with nothing to expand is inert content, not a disabled control:
          // browsers suppress pointer events over a disabled button AND its
          // descendants, which would swallow the hover tooltips inside the cells.
          <div className={cn(ROW_CLASS, 'flex-1', hasTrailing && 'pr-0')}>{cells}</div>
        )}
        {hasTrailing && <span className='flex shrink-0 items-center'>{entry.trailing}</span>}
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
  /** Rendered when there are no entries. */
  emptyState?: ReactNode
  /** Rendered after the rows (e.g. a "Load more" control). */
  footer?: ReactNode
}

/**
 * The one log for settings: each row is its description over a muted `actor · time` line, with
 * the event badge on the right, and expands to a tinted detail box. Audit logs, fork activity,
 * secret usage, credit usage, usage events, SCIM requests and data drain runs all render through
 * it, with a `DateRangeFilter` where the log has a period — callers own data fetching and map
 * their rows to {@link ActivityLogEntry}. Like an `activityListClass` list, it bleeds its rows'
 * own 8px, so their text lands on the column or card edge it sits in.
 */
export function ActivityLog({ entries, emptyState, footer }: ActivityLogProps) {
  if (entries.length === 0) return <>{emptyState}</>
  return (
    <div data-activity-log='' className={activityListClass}>
      {entries.map((entry) => (
        <ActivityLogRow key={entry.id} entry={entry} />
      ))}
      {footer && <div className='mt-0.5'>{footer}</div>}
    </div>
  )
}
