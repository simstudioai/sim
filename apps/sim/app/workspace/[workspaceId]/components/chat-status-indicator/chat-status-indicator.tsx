import type { ReactNode } from 'react'
import { Spinner } from '@sim/emcn'
import { Pin } from '@sim/emcn/icons'

interface ChatStatus {
  /** A run is in progress. */
  isActive?: boolean
  /** Has a reply the viewer has not opened, and is not the chat on screen. */
  isUnread?: boolean
  isPinned?: boolean
}

/**
 * The one glyph a chat row's trailing slot fits: a run in progress, then an unread reply, then
 * the pin, which the row's place in the list already conveys. A function rather than a component
 * so a slot can tell that there is nothing to show.
 */
export function chatStatusIndicator({ isActive, isUnread, isPinned }: ChatStatus): ReactNode {
  if (isActive) return <Spinner />
  if (isUnread) {
    return (
      <span
        aria-hidden='true'
        className='size-[6px] shrink-0 rounded-full bg-[var(--brand-accent)]'
      />
    )
  }
  if (isPinned) return <Pin aria-hidden='true' className='size-[12px] text-[var(--text-icon)]' />
  return undefined
}
