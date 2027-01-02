'use client'

import { createLogger } from '@sim/logger'
import { stopAllDesktopTools } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import { announceIdentityBoundary } from '@/stores/identity-boundary'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'
import { closeUserDataStorage, eraseUserDataStorage } from '@/stores/user-data-storage'

const logger = createLogger('Stores')

export const RECENT_IMPERSONATIONS_STORAGE_KEY = 'recent-impersonations'

/** Why desktop tools still running for the previous identity were cancelled. */
const SIGNED_OUT_ABORT_REASON = 'identity_boundary:clearUserData'

interface ClearUserDataOptions {
  preserveRecentImpersonations?: boolean
  /**
   * Erases IndexedDB and tells other tabs only once this resolves true, such as the request
   * ending the session. Until then IndexedDB is closed, not erased: a refused sign-out leaves the
   * same user signed in, with their unsynced edits kept for the next load.
   */
  sessionEndedIf?: Promise<boolean>
}

/**
 * Clears browser and in-memory data at an authenticated identity boundary, then erases IndexedDB
 * and tells the browser's other tabs. Returns whether the in-memory reset completed, so SPA
 * callers can fall back to a full document navigation when the reset chunk is unavailable.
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

  // Closing first stops the in-memory reset below from writing to IndexedDB again.
  closeUserDataStorage()

  try {
    const { resetAllStores } = await import('@/stores/reset-all-stores')
    await resetAllStores()
  } catch (error) {
    cleanupFailed = true
    inMemoryResetSucceeded = false
    logger.error('Error resetting in-memory user data:', { error })
  }

  useSettingsDirtyStore.getState().reset()
  const sessionEnded = (await options.sessionEndedIf?.catch(() => false)) ?? true
  if (sessionEnded) {
    await eraseUserDataStorage().catch((error) => {
      cleanupFailed = true
      logger.error('Error erasing user data from IndexedDB:', { error })
    })
    announceIdentityBoundary()
    if (!cleanupFailed) logger.info('User data cleared successfully')
  }
  return inMemoryResetSucceeded
}
