'use client'

import { memo } from 'react'
import { Chip, Spinner } from '@sim/emcn'
import { Square } from '@sim/emcn/icons'

interface RunStatusControlProps {
  running: number
  /** No cell has been claimed by a worker yet — everything counted is queued
   *  or pending, so labeling it "running" would be dishonest. Renders
   *  "Queueing" without a count instead. */
  queueing: boolean
  /** Omitted for a reader: the status shows, with no Stop all. */
  onStopAll?: () => void
  isStopping: boolean
  /** Set while the connection pauses editing: Stop all stays, disabled with this reason. */
  stopPausedReason?: string
}

/**
 * Run-status + Stop-all control rendered in the page header's leading actions
 * row when any workflow runs are active. Matches the in-cell running indicator
 * (spinner + muted text) for consistency.
 */
export const RunStatusControl = memo(function RunStatusControl({
  running,
  queueing,
  onStopAll,
  isStopping,
  stopPausedReason,
}: RunStatusControlProps) {
  return (
    <div className='flex items-center gap-1.5'>
      <div className='flex items-center gap-1.5 px-1 text-caption text-[var(--text-muted)]'>
        <Spinner />
        {queueing ? (
          <span>Queueing</span>
        ) : (
          <>
            <span className='tabular-nums'>{running}</span>
            <span>running</span>
          </>
        )}
      </div>
      {onStopAll && (
        <Chip
          leftIcon={Square}
          mobileIconOnly
          onClick={onStopAll}
          disabled={isStopping || Boolean(stopPausedReason)}
          disabledReason={stopPausedReason}
        >
          {isStopping ? 'Stopping…' : 'Stop all'}
        </Chip>
      )}
    </div>
  )
})
