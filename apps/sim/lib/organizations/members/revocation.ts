import { db } from '@sim/db'
import { apiKey, member, organization, session as sessionTable } from '@sim/db/schema'
import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
import { invalidateMembershipCache } from '@/lib/auth/security-policy'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Ending a person's live access: their sessions and their personal API keys.
 *
 * Shared by removal from an organization, suspension, and an email change, so
 * every path that must sign someone out does it the same way. Kept apart from
 * the membership primitives so the removal transaction can call it without a
 * module cycle.
 */

export interface RevokeSessionsResult {
  revoked: number
}

/**
 * Deletes a user's sessions and bumps the organization's security-policy
 * version in the same transaction.
 *
 * Impersonation sessions are spared: they are platform support tooling, not the
 * member's own access.
 */
export async function revokeUserSessionsTx(
  tx: DbOrTx,
  params: {
    userId: string
    organizationId: string
    spareSessionToken?: string
    spareSessionId?: string
  }
): Promise<RevokeSessionsResult> {
  const deleted = await tx
    .delete(sessionTable)
    .where(
      and(
        eq(sessionTable.userId, params.userId),
        isNull(sessionTable.impersonatedBy),
        ...(params.spareSessionToken ? [ne(sessionTable.token, params.spareSessionToken)] : []),
        ...(params.spareSessionId ? [ne(sessionTable.id, params.spareSessionId)] : [])
      )
    )
    .returning({ id: sessionTable.id })

  await tx
    .update(organization)
    .set({ securityPolicyVersion: sql`${organization.securityPolicyVersion} + 1` })
    .where(eq(organization.id, params.organizationId))

  return { revoked: deleted.length }
}

/**
 * Ends every session a user holds, whether or not they belong to an organization. A member goes
 * through {@link revokeUserSessionsTx}. Impersonation sessions are spared either way. Membership
 * is read inside the transaction, so a concurrent join or leave cannot leave the wrong
 * organization's version unbumped. With `revokeOAuthGrants`, the user's OAuth grants end in
 * the same transaction, so a connected app cannot outlive the sessions it was authorized from.
 */
export async function revokeAllUserSessions(
  userId: string,
  options: { revokeOAuthGrants?: boolean } = {}
): Promise<RevokeSessionsResult> {
  const { organizationId, revoked } = await db.transaction(async (tx) => {
    const [membership] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(1)
    const revoked = membership
      ? (await revokeUserSessionsTx(tx, { userId, organizationId: membership.organizationId }))
          .revoked
      : (
          await tx
            .delete(sessionTable)
            .where(and(eq(sessionTable.userId, userId), isNull(sessionTable.impersonatedBy)))
            .returning({ id: sessionTable.id })
        ).length
    /** After the sessions: a grant issued concurrently then fails its session reference. */
    if (options.revokeOAuthGrants) await revokeUserOAuthGrants(userId, tx)
    return { organizationId: membership?.organizationId ?? null, revoked }
  })
  if (organizationId) invalidateAfterSessionRevocation({ userId, organizationId })
  return { revoked }
}

/**
 * Drops the caches that make a revocation visible to the next request.
 *
 * Separate from the transaction on purpose: an in-process cache cleared before
 * the commit lands would be repopulated with the pre-commit answer.
 */
export function invalidateAfterSessionRevocation(params: {
  userId: string
  organizationId: string
}): void {
  invalidateMembershipCache(params.userId)
}

/**
 * Deletes a user's personal API keys.
 *
 * Workspace keys are left alone: they belong to the workspace and are shared, so
 * one person's departure must not break every automation using them.
 */
export async function revokePersonalApiKeysTx(
  tx: DbOrTx,
  params: { userId: string }
): Promise<{ revoked: number }> {
  const deleted = await tx
    .delete(apiKey)
    .where(and(eq(apiKey.userId, params.userId), eq(apiKey.type, 'personal')))
    .returning({ id: apiKey.id })
  return { revoked: deleted.length }
}
