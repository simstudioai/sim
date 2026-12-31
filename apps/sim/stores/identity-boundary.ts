'use client'

import { createLogger } from '@sim/logger'
import { noop } from '@sim/utils/helpers'
import { eraseUserDataStorage } from '@/stores/user-data-storage'

const logger = createLogger('IdentityBoundary')

/**
 * This browser's other tabs share its cookies, so an identity boundary in one tab is theirs too.
 * Sending and listening share one channel object, which never receives its own messages.
 */
let channel: BroadcastChannel | null | undefined

function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel =
      typeof window === 'undefined' || typeof BroadcastChannel === 'undefined'
        ? null
        : new BroadcastChannel('sim-identity-boundary')
  }
  return channel
}

/** Tells this browser's other tabs that the signed-in identity changed. */
export function announceIdentityBoundary(): void {
  try {
    getChannel()?.postMessage({ type: 'identity-boundary' })
  } catch (error) {
    logger.error('Failed to tell other tabs of the identity change', { error })
  }
}

/** Whether another tab ended this tab's session, so its leave prompts would only hold stale data. */
let sessionEndedElsewhere = false

/**
 * Whether another tab of this browser ended the session this tab was showing. A "Leave site?"
 * guard checks it: the edits it protects can no longer be saved, and staying would keep the
 * previous user's data on screen.
 */
export function isSessionEndedElsewhere(): boolean {
  return sessionEndedElsewhere
}

/**
 * Drops this tab's copy of the user's data and reloads it as whoever is now signed in once another
 * tab of this browser crosses an identity boundary. The tab that crossed
 * already cleared the storage all tabs share; this one clears its own tab storage, stops further
 * IndexedDB writes, and lets the reload discard what it holds in memory. Returns the unsubscribe.
 */
export function followIdentityBoundariesInOtherTabs(): () => void {
  const current = getChannel()
  if (!current) return noop
  const follow = () => {
    sessionEndedElsewhere = true
    try {
      sessionStorage.clear()
    } catch {}
    eraseUserDataStorage()
      .catch((error) => logger.error('Failed to erase user data for the other tab', { error }))
      .finally(() => window.location.reload())
  }
  current.addEventListener('message', follow)
  return () => current.removeEventListener('message', follow)
}
