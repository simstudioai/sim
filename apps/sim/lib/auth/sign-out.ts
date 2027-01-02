import { createLogger } from '@sim/logger'
import { signOut } from '@/lib/auth/client'
import { getDesktopBridge } from '@/lib/desktop'
import { clearUserData } from '@/stores'
import { saveUnsavedWork } from '@/stores/unsaved-work-registry'

const logger = createLogger('SignOut')

/** How long sign-out waits for open editors to save their unsaved edits. */
const UNSAVED_WORK_TIMEOUT_MS = 3_000

/**
 * Saves the unsaved edits of open editors in every tab, signs out, then clears the user's browser
 * data in every tab and opens `href`; reloads the page instead if sign-out failed or any in-memory
 * user state could not be cleared. Edits the server has not accepted by the end of the wait are
 * discarded with the rest of the user's browser data once the session has ended; a refused
 * sign-out keeps them in IndexedDB for the next load.
 */
export async function signOutAndRedirect(
  navigate: (href: string) => void,
  href = '/login?fromLogout=true'
): Promise<void> {
  let canNavigateInApp = false
  getDesktopBridge()?.signingOut?.()

  try {
    const unsaved = await saveUnsavedWork(UNSAVED_WORK_TIMEOUT_MS)
    if (unsaved.editors > 0 || unsaved.otherTabs > 0) {
      logger.warn('Signing out before every editor saved', unsaved)
    }
    const signedOut = (async () => {
      try {
        // Better Auth reports a refused sign-out in the result rather than by throwing.
        const result = await signOut()
        if (result?.error) throw new Error(result.error.message ?? 'Sign-out failed')
        return true
      } catch (error) {
        logger.error('Error signing out:', { error })
        return false
      }
    })()
    // IndexedDB is erased, and other tabs told, only once the session is gone.
    const inMemoryResetSucceeded = await clearUserData({ sessionEndedIf: signedOut })
    canNavigateInApp = (await signedOut) && inMemoryResetSucceeded
  } catch (error) {
    logger.error('Error clearing user data on sign-out:', { error })
  }

  if (canNavigateInApp) navigate(href)
  else window.location.assign(href)
}
