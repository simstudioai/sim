'use client'

import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import { signOut } from '@/lib/auth/client'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { clearUserData } from '@/stores'

const logger = createLogger('StaleSessionRecovery')

/** How long clearing may take before the reload goes anyway. */
const CLEAR_TIMEOUT_MS = 3000

/**
 * Signs out (clearing every auth cookie server-side), wipes per-user client
 * state, and navigates to login. Returns false without navigating when the
 * sign-out request fails — the cookies are still set, so going to /login
 * would only get bounced back into the app by the middleware.
 *
 * Shared by the /workspace loader (stale-cookie 401s and clean-null sessions)
 * and the session-expired screen, so every identity-recovery path clears
 * cookies and persisted client state the same way.
 */
export async function recoverFromStaleSession(): Promise<boolean> {
  try {
    await signOut()
  } catch (error) {
    logger.error('Failed to sign out while recovering from a stale session:', error)
    return false
  }
  await clearUserData()
  window.location.assign('/login')
  return true
}

/**
 * Clears the previous person's client state and reloads into the app as whoever the browser is
 * now signed in as. Never signs out: the session cookie already belongs to the new person.
 * Reloads even when clearing fails or hangs, because the document load drops what is in memory.
 */
export async function reloadAsCurrentUser(options: {
  preserveRecentImpersonations: boolean
}): Promise<void> {
  await Promise.race([Promise.allSettled([clearUserData(options)]), sleep(CLEAR_TIMEOUT_MS)])
  window.location.assign(APP_ENTRY_PATH)
}
