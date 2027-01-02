'use client'

import { useEffect, useState } from 'react'

/**
 * How long an ended turn's outcome settles before it is spoken: a stop marks the message a render
 * after the reply stops streaming, and the region must not say "replied" and then "stopped".
 */
const OUTCOME_SETTLE_MS = 200

type TurnAnnouncement =
  { phase: 'quiet' } | { phase: 'responding' } | { phase: 'ended'; turnId?: string }

interface TurnStatusProps {
  /** True from a send until the reply stops streaming. */
  isResponding: boolean
  /** The transcript's last message, so an outcome is only read for the turn that ended. */
  lastMessageId: string | undefined
  /**
   * How the last turn ended (replied, stopped, or its failure), read live from its message and
   * spoken once it settles, or `''` to say nothing.
   */
  outcome: string
  /**
   * What the turn is waiting on the user for (a permission, a terminal handoff, a question, an input
   * card), or `null`. While set it replaces whatever the region would otherwise say; it never moves
   * focus.
   */
  awaiting: string | null
  /** Who replies, as the surface names it: Sim in the app, the chat's own title when deployed. */
  name?: string
}

/**
 * A chat's one status region. It is mounted empty and speaks only when a turn starts, when it stops
 * to wait for the user, and when it ends, so a screen reader hears where the turn stands and never
 * the streamed text or per-tool progress. Shared by every chat surface.
 */
export function TurnStatus({
  isResponding,
  lastMessageId,
  outcome,
  awaiting,
  name = 'Sim',
}: TurnStatusProps) {
  // Responding reads false until the empty region has committed, so a chat opened mid-turn still
  // announces it: a live region mounted with its text already in it is not spoken.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const responding = mounted && isResponding
  const [wasResponding, setWasResponding] = useState(false)
  const [announcement, setAnnouncement] = useState<TurnAnnouncement>({ phase: 'quiet' })
  const [settled, setSettled] = useState(false)
  if (responding !== wasResponding) {
    setWasResponding(responding)
    setSettled(false)
    setAnnouncement(
      responding ? { phase: 'responding' } : { phase: 'ended', turnId: lastMessageId }
    )
  }
  useEffect(() => {
    if (announcement.phase !== 'ended') return
    const timer = window.setTimeout(() => setSettled(true), OUTCOME_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [announcement])
  const text =
    awaiting ??
    (announcement.phase === 'responding'
      ? `${name} is responding`
      : announcement.phase === 'ended' && settled && announcement.turnId === lastMessageId
        ? outcome
        : '')
  return (
    <div role='status' className='sr-only'>
      {text}
    </div>
  )
}
