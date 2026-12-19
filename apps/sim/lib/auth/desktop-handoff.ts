import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
import { APIError } from 'better-auth/api'
import { auth } from '@/lib/auth'
import { isSessionActive } from '@/lib/auth/session-liveness'

const logger = createLogger('DesktopHandoff')

/**
 * Identifier namespace Better Auth's one-time-token plugin reads in
 * `/one-time-token/verify`. The row is written here rather than through
 * `generateOneTimeToken` so the token resolves to a session minted for the
 * desktop app — see {@link createDesktopHandoffToken}. This constant is the
 * only coupling to the plugin's storage layout, and it holds because the
 * plugin's `storeToken` option is left at its `'plain'` default, so the token
 * is stored verbatim rather than hashed.
 */
const ONE_TIME_TOKEN_IDENTIFIER_PREFIX = 'one-time-token:'

/** Matches the token length Better Auth generates for its own one-time tokens. */
const HANDOFF_TOKEN_LENGTH = 32

/**
 * The browser navigates straight to the desktop app's loopback listener once
 * the token is minted, so a redeem lands within seconds. Kept short because this
 * token is a bearer credential that grants a session, and set here rather than
 * inherited: `/one-time-token/verify` enforces the expiry stored on the row, so
 * this TTL holds whatever the plugin-wide `expiresIn` happens to be.
 */
const HANDOFF_TOKEN_TTL_MS = 3 * 60 * 1000

/**
 * Recorded as the session's user agent. The row is created while handling the
 * *browser's* request, so the real user agent would misattribute the desktop's
 * session to the browser in session listings and audit trails.
 */
const DESKTOP_SESSION_USER_AGENT = 'Sim Desktop'

/** The browser session authorizing a desktop sign-in. */
interface AuthorizingSession {
  userId: string
  sessionId: string
  /** When that session's user signed in. */
  createdAt: Date
}

/**
 * Mints a one-time token that signs the desktop app in on a session of its own.
 *
 * The desktop session keeps the authorizing session's sign-in time rather than
 * starting a new one. It is handed over, not earned by signing in again, so it
 * must not look like a fresh sign-in to the check that asks for one (turning on
 * two-factor authentication without a password) or restart an organization's
 * maximum session lifetime, which is measured from that time.
 *
 * Better Auth's `generateOneTimeToken` binds the token to the *calling* session
 * row, and `/one-time-token/verify` then hands that same row's cookie to
 * whoever redeems it. Used as-is, the desktop app and the browser that
 * authorized it share a single session: signing out of either deletes the row
 * the other is still presenting, leaving that client holding a cookie for a
 * session that no longer exists.
 *
 * A session per device is what Better Auth's own device authorization grant
 * does, and what RFC 8252 assumes of a native app: sign-out, revocation, and
 * expiry apply to one surface at a time.
 *
 * The authorizing session is checked again once the desktop one exists. Whatever
 * ended it meanwhile ended every session it saw, and did not see this one.
 */
export async function createDesktopHandoffToken({
  userId,
  sessionId,
  createdAt,
}: AuthorizingSession): Promise<string> {
  const ctx = await auth.$context
  /** `overrideAll`: Better Auth otherwise stamps a new session with the current time. */
  const desktopSession = await ctx.internalAdapter.createSession(
    userId,
    false,
    { userAgent: DESKTOP_SESSION_USER_AGENT, createdAt },
    true
  )
  if (!(await isSessionActive({ kind: 'session', userId, sessionId }))) {
    await ctx.internalAdapter.deleteSession(desktopSession.token)
    throw new APIError('FORBIDDEN', { message: 'Your session ended. Sign in again.' })
  }

  const token = generateShortId(HANDOFF_TOKEN_LENGTH)
  await ctx.internalAdapter.createVerificationValue({
    value: desktopSession.token,
    identifier: `${ONE_TIME_TOKEN_IDENTIFIER_PREFIX}${token}`,
    expiresAt: new Date(Date.now() + HANDOFF_TOKEN_TTL_MS),
  })

  logger.info('Minted desktop handoff token', { userId, sessionId: desktopSession.id })
  return token
}
