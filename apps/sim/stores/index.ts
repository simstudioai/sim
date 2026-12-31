'use client'

import { createLogger } from '@sim/logger'
import { stopAllDesktopTools } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'
import { eraseUserDataStorage } from '@/stores/user-data-storage'

const logger = createLogger('Stores')

export const RECENT_IMPERSONATIONS_STORAGE_KEY = 'recent-impersonations'

/** Why desktop tools still running for the previous identity were cancelled. */
const SIGNED_OUT_ABORT_REASON = 'identity_boundary:clearUserData'

/**
 * This browser's other tabs share its cookies, so an identity boundary in one tab is theirs too:
 * each clears its own copy of the user's data and reloads as whoever is now signed in.
 */
const IDENTITY_BOUNDARY_CHANNEL = 'sim-identity-boundary'

interface ClearUserDataOptions {
  preserveRecentImpersonations?: boolean
  /** False when this clear answers another tab's notice, which that tab already sent. */
  notifyOtherTabs?: boolean
}

/**
 * Clears browser and in-memory data at an authenticated identity boundary.
 * Returns whether the in-memory reset completed, so SPA callers can fall back
 * to a full document navigation when the reset chunk is unavailable.
 */
export async function clearUserData(options: ClearUserDataOptions = {}): Promise<boolean> {
  if (typeof window === 'undefined') return true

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
  const indexedDbErased = eraseUserDataStorage().then(
    () => true,
    (error) => {
      logger.error('Error erasing user data from IndexedDB:', { error })
      return false
    }
  )

  try {
    const { resetAllStores } = await import('@/stores/reset-all-stores')
    await resetAllStores()
  } catch (error) {
    cleanupFailed = true
    inMemoryResetSucceeded = false
    logger.error('Error resetting in-memory user data:', { error })
  }

  if (!(await indexedDbErased)) cleanupFailed = true

  if (!cleanupFailed) logger.info('User data cleared successfully')
  useSettingsDirtyStore.getState().reset()
  if (options.notifyOtherTabs !== false) notifyOtherTabs(options)
  return inMemoryResetSucceeded
}

function notifyOtherTabs({ preserveRecentImpersonations = false }: ClearUserDataOptions): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(IDENTITY_BOUNDARY_CHANNEL)
    channel.postMessage({ preserveRecentImpersonations })
    channel.close()
  } catch (error) {
    logger.error('Error notifying other tabs of the identity change:', { error })
  }
}

/**
 * Clears this tab's user data and reloads it when another tab of this browser crosses an
 * identity boundary. Returns the unsubscribe.
 */
export function followIdentityBoundariesInOtherTabs(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel(IDENTITY_BOUNDARY_CHANNEL)
  channel.onmessage = (event: MessageEvent<{ preserveRecentImpersonations?: unknown }>) => {
    void clearUserData({
      preserveRecentImpersonations: event.data?.preserveRecentImpersonations === true,
      notifyOtherTabs: false,
    }).finally(() => window.location.reload())
  }
  return () => channel.close()
}
