'use client'

import { type ReactNode, useEffect, useState } from 'react'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import { formatElapsed } from '@/app/(product)/_lib/shared/time'

/** The current instant, ticking each second while `active`, and taken once more as it stops. */
function useClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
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

interface RunSummaryProps {
  running: boolean
  /** When the message this turn answers was sent. */
  startedAt?: number
  /** When the turn was stored, which is when it finished. */
  endedAt?: number
  initiallyOpen: boolean
  /** The turn's tool calls and thinking, which the header expands; absent when it used none. */
  children?: ReactNode
}

/**
 * The line every assistant message opens with (L511–517): "Working for …" while it runs, then
 * "Worked for 2m 42s", above the run's rule. With activity it is a collapsible section header that
 * expands the calls and thinking, each a heading gap apart.
 */
export function RunSummary({
  running,
  startedAt,
  endedAt,
  initiallyOpen,
  children,
}: RunSummaryProps) {
  const now = useClock(running)
  // A turn seen running here ends when this clock stopped; one loaded settled ends when it was stored.
  // Seen running at any point, a retry included, not only when it mounted.
  const [watched, setWatched] = useState(running)
  if (running && !watched) setWatched(true)
  const [open, setOpen] = useState<boolean | null>(null)
  const end = running || watched ? now : endedAt
  const elapsed = startedAt !== undefined && end !== undefined ? formatElapsed(end - startedAt) : ''
  const label = running
    ? elapsed
      ? `Working for ${elapsed}`
      : 'Working…'
    : elapsed
      ? `Worked for ${elapsed}`
      : 'Worked'
  return (
    <>
      {children ? (
        <PageOverflow>
          <Section
            label={label}
            size='default'
            collapse={{ open: open ?? (running || initiallyOpen), onOpenChange: setOpen }}
            empty={label}
          >
            <div className={styles.runActivity}>{children}</div>
          </Section>
        </PageOverflow>
      ) : (
        <p className={styles.status}>{label}</p>
      )}
      <hr className={styles.runRule} />
    </>
  )
}
