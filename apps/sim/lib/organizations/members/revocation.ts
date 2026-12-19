import { db } from '@sim/db'
import { apiKey, session as sessionTable } from '@sim/db/schema'
import { and, eq, isNull, ne } from 'drizzle-orm'
import { revokeUserOAuthGrants } from '@/lib/auth/oauth-access-token'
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
 * Deletes a user's sessions. Every session read checks the session row, so the
 * next request on a deleted session is refused.
 *
 * Impersonation sessions are spared unless `includeImpersonation` is set: they are platform
 * support tooling, not the member's own access.
 */
export async function revokeUserSessionsTx(
  tx: DbOrTx,
  params: {
    userId: string
    spareSessionToken?: string
    spareSessionId?: string
    includeImpersonation?: boolean
  }
): Promise<RevokeSessionsResult> {
  const deleted = await tx
    .delete(sessionTable)
    .where(
      and(
        eq(sessionTable.userId, params.userId),
        ...(params.includeImpersonation ? [] : [isNull(sessionTable.impersonatedBy)]),
        ...(params.spareSessionToken ? [ne(sessionTable.token, params.spareSessionToken)] : []),
        ...(params.spareSessionId ? [ne(sessionTable.id, params.spareSessionId)] : [])
      )
    )
    .returning({ id: sessionTable.id })

  return { revoked: deleted.length }
}

/**
 * Ends every session a user holds, sparing impersonation sessions. With `revokeOAuthGrants`, the
 * user's OAuth grants end in the same transaction, so a connected app cannot outlive the sessions
 * it was authorized from.
 */
export async function revokeAllUserSessions(
  userId: string,
  options: { revokeOAuthGrants?: boolean } = {}
): Promise<RevokeSessionsResult> {
  return db.transaction(async (tx) => {
    const result = await revokeUserSessionsTx(tx, { userId })
    /** After the sessions: a grant issued concurrently then fails its session reference. */
    if (options.revokeOAuthGrants) await revokeUserOAuthGrants(userId, tx)
    return result
  })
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
