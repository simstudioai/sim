'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { formatDuration } from '@sim/utils/formatting'
import { ACTIVITY_LABEL_CLASS } from '@/components/ui/activity-status'
import { ActivityDisclosure } from '@/app/workspace/[workspaceId]/home/components/message-content/components/agent-group/activity-disclosure'
import { useHoldReadingPosition } from '@/app/workspace/[workspaceId]/home/components/message-content/components/use-hold-reading-position'

/** How far this clock may differ from the stored end and still be transport delay. */
const CLOCK_TOLERANCE_MS = 5_000

/** The current instant while `active`, then the instant it stopped; absent if it never ran. */
function useClock(active: boolean): number | undefined {
  const [now, setNow] = useState(() => (active ? Date.now() : undefined))
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    return () => {
      clearInterval(tick)
      setNow(Date.now())
    }
  }, [active])
  return now
}

interface RunTiming {
  running: boolean
  /** Epoch ms of the message this turn answers. */
  startedAt?: number
  /** Epoch ms the reply was stored, which is when it finished. */
  endedAt?: number
}

/**
 * The run's label, ticking on its own so nothing around it renders each second. A turn seen
 * running here ends when this clock stopped, so the figure holds still when the stored reply
 * replaces the live one, unless the two disagree (this device slept or reconnected, or its clock
 * is off): then the stored end is the true one.
 */
function RunLabel({ running, startedAt, endedAt }: RunTiming) {
  const now = useClock(running)
  const disagrees =
    !running &&
    now !== undefined &&
    endedAt !== undefined &&
    Math.abs(now - endedAt) > CLOCK_TOLERANCE_MS
  const end = disagrees ? endedAt : (now ?? endedAt)
  const elapsed = startedAt !== undefined && end !== undefined ? end - startedAt : 0
  /** A turn stored whole has no measurable length, so under a second reads without one. */
  const duration = elapsed >= 1_000 ? formatDuration(elapsed) : null

  if (running) return duration ? `Working for ${duration}` : 'Working…'
  return duration ? `Worked for ${duration}` : 'Worked'
}

interface RunSummaryProps extends RunTiming {
  /** The transcript's last turn, whose height the virtualizer leaves to its content. */
  isLast: boolean
  expanded: boolean
  onToggle: () => void
  /** The turn's activity, which the header expands; absent when it has none. */
  children?: ReactNode
}

/**
 * The line every reply opens with, above the turn's rule: "Working for …" while it runs, then
 * "Worked for 2m 42s". With activity it is a disclosure over the turn's steps.
 */
export function RunSummary({ isLast, expanded, onToggle, children, ...timing }: RunSummaryProps) {
  const ref = useRef<HTMLDivElement>(null)
  useHoldReadingPosition(ref, isLast)
  const header = (
    <span className={ACTIVITY_LABEL_CLASS}>
      <span className='tabular-nums select-none'>
        <RunLabel {...timing} />
      </span>
    </span>
  )

  return (
    <div ref={ref} data-chat-activity data-run-summary className='flex min-w-0 flex-col gap-2'>
      {children ? (
        <ActivityDisclosure
          header={header}
          expanded={expanded}
          onToggle={onToggle}
          isStreaming={timing.running}
          unbounded
        >
          <div className='flex min-w-0 flex-col gap-2'>{children}</div>
        </ActivityDisclosure>
      ) : (
        header
      )}
      <hr className='border-t border-[var(--border)]/50' />
    </div>
  )
}
