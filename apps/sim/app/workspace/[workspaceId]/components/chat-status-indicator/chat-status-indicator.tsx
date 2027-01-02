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
 * the pin, which the row's place in the list already conveys. The spinner and dot are hidden from
 * assistive technology, so each carries a visually hidden word. A function rather than a component
 * so a slot can tell that there is nothing to show.
 */
export function chatStatusIndicator({ isActive, isUnread, isPinned }: ChatStatus): ReactNode {
  if (isActive) {
    return (
      <>
        <Spinner />
        <span className='sr-only'>Running</span>
      </>
    )
  }
  if (isUnread) {
    return (
      <>
        <span aria-hidden='true' className='size-2 shrink-0 rounded-full bg-[var(--brand-blue)]' />
        <span className='sr-only'>Unread</span>
      </>
    )
  }
  if (isPinned) return <Pin aria-hidden='true' className='size-4 text-[var(--text-icon)]' />
  return undefined
}
