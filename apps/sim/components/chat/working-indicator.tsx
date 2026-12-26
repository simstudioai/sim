'use client'

import { useEffect, useState } from 'react'
import { Spinner } from '@sim/emcn'
import { formatDuration } from '@sim/utils/formatting'

interface WorkingIndicatorProps {
  /** The activity phrase; a reply that names no phase is "Working". */
  label?: string
  /** Shows "for 42s" after the label; a phase that names a single step reads better without it. */
  timed?: boolean
}

/**
 * Every chat's one "awaiting reply" line: the platform spinner beside "Working…", then
 * "Working for 2m 42s", timed from when the indicator appeared. Only this
 * line re-renders as it ticks.
 */
export function WorkingIndicator({ label = 'Working', timed = true }: WorkingIndicatorProps) {
  const [startedAt] = useState(Date.now)
  const [now, setNow] = useState(startedAt)
  useEffect(() => {
    if (!timed) return
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(tick)
  }, [timed])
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
