import { createLogger } from '@sim/logger'
import { signOut } from '@/lib/auth/client'
import { getDesktopBridge } from '@/lib/desktop'
import { clearUserData } from '@/stores'

const logger = createLogger('SignOut')

/**
 * Signs out, clears in-memory user state, then opens `href`; reloads the page instead if any
 * in-memory user state could not be cleared.
 */
export async function signOutAndRedirect(
  navigate: (href: string) => void,
  href = '/login?fromLogout=true'
): Promise<void> {
  let canNavigateInApp = false
  getDesktopBridge()?.signingOut?.()

  try {
    const [, inMemoryResetSucceeded] = await Promise.all([signOut(), clearUserData()])
    canNavigateInApp = inMemoryResetSucceeded
  } catch (error) {
    logger.error('Error signing out:', { error })
  }

  if (canNavigateInApp) navigate(href)
  else window.location.assign(href)
}
