import { session as sessionTable, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { Session } from 'better-auth'
import { APIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { getAccessControlConfig, isEmailAdmittedByAccessControl } from '@/lib/auth/access-control'
import { ACCESS_RESTRICTED_ERROR_CODE, ACCESS_RESTRICTED_MESSAGE } from '@/lib/auth/constants'
import { getAuthDatabase } from '@/lib/auth/database-context'
import { clampExpiryForSession } from '@/lib/auth/session-policy'
import { assertSsoRequirementSatisfied, satisfiesSsoRequirement } from '@/lib/auth/sso-policy'
import { assertTwoFactorAllowsSession } from '@/lib/auth/two-factor/guard'
import { getUserOrganization, type UserMembership } from '@/lib/organizations/membership-read'

const logger = createLogger('SessionHooks')

/**
 * The least time between two slides of one session's expiry. Better Auth slides a session on any
 * read once its expiry is under `expiresIn - updateAge` away, and a session policy's clamp keeps it
 * there, so without this every read would rewrite the row and re-send the cookie. An hour keeps
 * idle timeouts accurate to the hour and leaves daily-slid 30-day sessions unchanged.
 */
const SESSION_REFRESH_INTERVAL_MS = 60 * 60 * 1000

/**
 * Whether the session behind this token was created or slid within the refresh interval. It only
 * spares a slide, so when it cannot tell it answers no and the request goes on as it would have.
 */
export async function wasSessionRefreshedRecently(token: string): Promise<boolean> {
  try {
    const [row] = await getAuthDatabase()
      .select({ updatedAt: sessionTable.updatedAt })
      .from(sessionTable)
      .where(eq(sessionTable.token, token))
      .limit(1)
    return row !== undefined && Date.now() - row.updatedAt.getTime() < SESSION_REFRESH_INTERVAL_MS
  } catch (error) {
    logger.warn('Could not read when the session last slid', { error })
    return false
  }
}

/**
 * Rejects accounts access control does not admit and applies membership policy using the adapter's
 * current transaction.
 * `context` is the endpoint creating the session; its path is what tells an organization's sign-in
 * requirement whether this session came from the identity provider.
 */
export async function prepareSessionForCreation<T extends Session>(
  session: T,
  context?: { path?: string } | null
) {
  const executor = getAuthDatabase()
  const accessControl = await getAccessControlConfig()
  const [sessionUser] = await executor
    .select({ email: user.email, suspendedAt: user.suspendedAt })
    .from(user)
    .where(eq(user.id, session.userId))
    .limit(1)

  if (sessionUser?.suspendedAt) {
    logger.warn('Blocking session creation for suspended account', { userId: session.userId })
    throw new APIError('FORBIDDEN', {
      message: 'This account is suspended. Please contact your administrator.',
    })
  }

  if (!isEmailAdmittedByAccessControl(sessionUser?.email, accessControl)) {
    logger.warn('Blocking session creation for an account access control does not admit', {
      userId: session.userId,
    })
    throw new APIError('FORBIDDEN', {
      code: ACCESS_RESTRICTED_ERROR_CODE,
      message: ACCESS_RESTRICTED_MESSAGE,
    })
  }

  /**
   * Before the membership fallback below, which admits a sign-in when its read fails: a two-factor
   * state that cannot be read must refuse, never admit.
   */
  await assertTwoFactorAllowsSession(session.userId, context?.path, executor)

  /**
   * A membership that cannot be read is not a membership that does not exist, so a failed lookup
   * refuses the sign-in methods an organization could be requiring against — and only those. Every
   * other path keeps the old behavior of continuing without an organization, so a database blip
   * does not cost a sign-in to people this setting has nothing to say about.
   */
  let membership: UserMembership | null
  try {
    membership = await getUserOrganization(session.userId, executor)
  } catch (error) {
    if (!satisfiesSsoRequirement(context?.path)) throw error
    logger.error('Error reading organization membership', { error, userId: session.userId })
    return { data: session }
  }

  if (!membership) return { data: session }
  /** The session carries any organization; only a team sets sign-in or expiry policy. */
  if (membership.kind === 'personal') {
    return { data: { ...session, activeOrganizationId: membership.organizationId } }
  }

  /**
   * Outside the fallback below on purpose: a requirement that cannot be read is not a requirement
   * that does not apply, and admitting a password sign-in because a lookup failed is exactly the
   * bypass the setting exists to prevent.
   */
  await assertSsoRequirementSatisfied(
    { userId: session.userId, organizationId: membership.organizationId, role: membership.role },
    context?.path,
    executor
  )

  try {
    const expiresAt = await clampExpiryForSession(session, membership.organizationId, executor)
    return {
      data: { ...session, expiresAt, activeOrganizationId: membership.organizationId },
    }
  } catch (error) {
    /** Session policy is an expiry clamp; failing to read it must not cost a valid sign-in. */
    logger.error('Error clamping session expiry', { error, userId: session.userId })
    return { data: { ...session, activeOrganizationId: membership.organizationId } }
  }
}
