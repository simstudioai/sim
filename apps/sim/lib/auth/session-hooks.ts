import { member, user } from '@sim/db/schema'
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

const logger = createLogger('SessionHooks')

/** Whose session each Better Auth request tried to create, keyed by the request's auth context. */
const sessionSubjects = new WeakMap<object, string>()

/**
 * The account a request's sign-in resolved to, known even when {@link prepareSessionForCreation}
 * refused the session. A provider callback names no account of its own, so without this a refusal
 * could not be attributed to anyone.
 */
export function getSessionSubject(authContext: object): string | undefined {
  return sessionSubjects.get(authContext)
}

/**
 * Rejects accounts access control does not admit and applies membership policy using the adapter's
 * current transaction.
 * `context` is the endpoint creating the session; its path is what tells an organization's sign-in
 * requirement whether this session came from the identity provider.
 */
export async function prepareSessionForCreation<T extends Session>(
  session: T,
  context?: { path?: string; context?: object } | null
) {
  if (context?.context) sessionSubjects.set(context.context, session.userId)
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
  let membership: { organizationId: string; role: string } | undefined
  try {
    /** Users belong to at most one organization, the same assumption the expiry clamp makes. */
    ;[membership] = await executor
      .select({ organizationId: member.organizationId, role: member.role })
      .from(member)
      .where(eq(member.userId, session.userId))
      .limit(1)
  } catch (error) {
    if (!satisfiesSsoRequirement(context?.path)) throw error
    logger.error('Error reading organization membership', { error, userId: session.userId })
    return { data: session }
  }

  if (!membership) return { data: session }

  /**
   * Outside the fallback below on purpose: a requirement that cannot be read is not a requirement
   * that does not apply, and admitting a password sign-in because a lookup failed is exactly the
   * bypass the setting exists to prevent.
   */
  await assertSsoRequirementSatisfied(
    { userId: session.userId, ...membership },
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
