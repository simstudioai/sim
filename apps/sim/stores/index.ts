'use client'

import { createLogger } from '@sim/logger'
import { noop } from '@sim/utils/helpers'
import { stopAllDesktopTools } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'
import { eraseUserDataStorage } from '@/stores/user-data-storage'

const logger = createLogger('Stores')

export const RECENT_IMPERSONATIONS_STORAGE_KEY = 'recent-impersonations'

/** Why desktop tools still running for the previous identity were cancelled. */
const SIGNED_OUT_ABORT_REASON = 'identity_boundary:clearUserData'

interface ClearUserDataOptions {
  preserveRecentImpersonations?: boolean
  /** Holds the notice to other tabs until this settles, such as the request ending the session. */
  notifyOtherTabsAfter?: Promise<unknown>
}

interface IdentityBoundaryNotice {
  preserveRecentImpersonations?: unknown
}

/**
 * This browser's other tabs share its cookies, so an identity boundary in one tab is theirs too.
 * Sending and listening share one channel object, which never receives its own messages.
 */
let identityChannel: BroadcastChannel | null | undefined

function getIdentityChannel(): BroadcastChannel | null {
  if (identityChannel === undefined) {
    identityChannel =
      typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('sim-identity-boundary')
  }
  return identityChannel
}

/**
 * Clears this tab's browser and in-memory user data at an authenticated identity boundary, then
 * tells the browser's other tabs to do the same. Returns whether the in-memory reset completed, so
 * SPA callers can fall back to a full document navigation when the reset chunk is unavailable.
 */
export async function clearUserData(options: ClearUserDataOptions = {}): Promise<boolean> {
  if (typeof window === 'undefined') return true
  const inMemoryResetSucceeded = await clearThisTab(options)
  await options.notifyOtherTabsAfter?.catch(noop)
  try {
    getIdentityChannel()?.postMessage({
      preserveRecentImpersonations: options.preserveRecentImpersonations === true,
    } satisfies IdentityBoundaryNotice)
  } catch (error) {
    logger.error('Error notifying other tabs of the identity change:', { error })
  }
  return inMemoryResetSucceeded
}

async function clearThisTab(options: ClearUserDataOptions): Promise<boolean> {
  let cleanupFailed = false
  let inMemoryResetSucceeded = true

  stopAllDesktopTools(SIGNED_OUT_ABORT_REASON)

  try {
    const keysToKeep = [
      'next-favicon',
      'sim-theme',
      ...(options.preserveRecentImpersonations ? [RECENT_IMPERSONATIONS_STORAGE_KEY] : []),
    ]
    const keysToRemove = Object.keys(localStorage).filter((key) => !keysToKeep.includes(key))
    keysToRemove.forEach((key) => localStorage.removeItem(key))
  } catch (error) {
    cleanupFailed = true
    logger.error('Error clearing local user data:', { error })
  }

  try {
    sessionStorage.clear()
  } catch (error) {
    cleanupFailed = true
    logger.error('Error clearing tab-scoped user data:', { error })
  }

  // Erasing first stops the in-memory reset below from writing to IndexedDB again.
  const indexedDbErased = eraseUserDataStorage().catch((error) => {
    cleanupFailed = true
    logger.error('Error erasing user data from IndexedDB:', { error })
  })

  try {
    const { resetAllStores } = await import('@/stores/reset-all-stores')
    await resetAllStores()
  } catch (error) {
    cleanupFailed = true
    inMemoryResetSucceeded = false
    logger.error('Error resetting in-memory user data:', { error })
  }

  await indexedDbErased

  if (!cleanupFailed) logger.info('User data cleared successfully')
  useSettingsDirtyStore.getState().reset()
  return inMemoryResetSucceeded
}

/** Keeps "Leave site?" prompts from holding a tab on data its session no longer owns. */
function stopUnloadPrompts(event: BeforeUnloadEvent): void {
  event.stopImmediatePropagation()
}

/**
 * While this tab is signed in, clears its user data and reloads it as whoever is now signed in
 * once another tab of this browser crosses an identity boundary. Returns the unsubscribe.
 */
export function followIdentityBoundariesInOtherTabs(): () => void {
  const channel = getIdentityChannel()
  if (!channel) return () => {}
  const follow = (event: MessageEvent<IdentityBoundaryNotice>) => {
    void clearThisTab({
      preserveRecentImpersonations: event.data?.preserveRecentImpersonations === true,
    }).finally(() => {
      window.addEventListener('beforeunload', stopUnloadPrompts, { capture: true })
      window.location.reload()
    })
  }
  channel.addEventListener('message', follow)
  return () => channel.removeEventListener('message', follow)
}
