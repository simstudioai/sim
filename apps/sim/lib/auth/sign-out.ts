import { createLogger } from '@sim/logger'
import { signOut } from '@/lib/auth/client'
import { getDesktopBridge } from '@/lib/desktop'
import { clearUserData } from '@/stores'
import { saveUnsavedWork } from '@/stores/unsaved-work-registry'

const logger = createLogger('SignOut')

/** How long sign-out waits for open editors to save their unsaved edits. */
const UNSAVED_WORK_TIMEOUT_MS = 3_000

/**
 * Saves open editors' unsaved edits, signs out, then clears the user's browser data and opens
 * `href`; reloads the page instead if sign-out failed or any in-memory user state could not be
 * cleared. Edits the server still has not accepted after the wait are discarded with the rest
 * of the user's browser data.
 */
export async function signOutAndRedirect(
  navigate: (href: string) => void,
  href = '/login?fromLogout=true'
): Promise<void> {
  let canNavigateInApp = false
  getDesktopBridge()?.signingOut?.()

  try {
    const unsaved = await saveUnsavedWork(UNSAVED_WORK_TIMEOUT_MS)
    if (unsaved > 0) logger.warn('Signing out before every editor saved', { unsaved })
    // Other tabs reload once the data is cleared, so the session must already be gone.
    const signedOut = await signOut().then(
      () => true,
      (error) => {
        logger.error('Error signing out:', { error })
        return false
      }
    )
    const inMemoryResetSucceeded = await clearUserData()
    canNavigateInApp = signedOut && inMemoryResetSucceeded
  } catch (error) {
    logger.error('Error signing out:', { error })
  }

  if (canNavigateInApp) navigate(href)
  else window.location.assign(href)
}
