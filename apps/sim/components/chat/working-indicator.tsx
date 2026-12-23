'use client'

import { useEffect, useState } from 'react'
import { Spinner } from '@sim/emcn'
import { formatDuration } from '@sim/utils/formatting'

interface WorkingIndicatorProps {
  /** The activity phrase; a reply that names no phase is "Working". */
  label?: string
  /** Ticks the clock once a second; a hidden indicator passes false and costs nothing. */
  active?: boolean
  /**
   * When the clock starts. A caller whose indicator can unmount mid-reply passes its own start so
   * the clock doesn't restart; otherwise it starts when the indicator mounts.
   */
  startedAt?: number
  /** Shows "for 42s" after the label; a phase that names a single step reads better without it. */
  timed?: boolean
}

/**
 * Every chat's one "awaiting reply" line: the platform spinner beside "Working…", then
 * "Working for 2m 42s", timed from `startedAt` (or from when the indicator appeared). Only this
 * line re-renders as it ticks.
 */
export function WorkingIndicator({
  label = 'Working',
  active = true,
  startedAt: startedAtProp,
  timed = true,
}: WorkingIndicatorProps) {
  const [mountedAt] = useState(Date.now)
  const startedAt = startedAtProp ?? mountedAt
  const [now, setNow] = useState(mountedAt)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(tick)
  }, [active])
  const elapsedMs = now - startedAt
  return (
    <div className='flex animate-stream-fade-in items-center gap-2'>
      <span className='flex size-4 shrink-0 items-center justify-center'>
        <Spinner />
      </span>
      <span className='text-sm text-[var(--text-muted)] tabular-nums'>
        {!timed || elapsedMs < 1_000 ? `${label}…` : `${label} for ${formatDuration(elapsedMs)}`}
      </span>
    </div>
  )
}
