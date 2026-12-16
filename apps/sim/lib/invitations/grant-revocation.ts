import { invitation, invitationWorkspaceGrant } from '@sim/db/schema'
import { and, count, eq, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Revokes one workspace's grant from a pending invitation, cancelling the whole
 * invitation only when that was its last grant.
 *
 * One invitation can span several workspaces, so revoking from a single
 * workspace's member list must not destroy the grants to its siblings — an
 * admin of one workspace has no authority over the others. Removing the final
 * grant would otherwise strand a pending invitation that grants nothing, so
 * that case cancels it instead.
 *
 * Transaction-local: callers must already hold the canonical
 * invitation/workspace advisory lock set. Keeping the grant deletion and
 * final-grant cancellation in one implementation prevents direct grants,
 * scoped revocation, and future callers from drifting on multi-workspace
 * invitation semantics.
 */
export async function revokeInvitationWorkspaceGrantTx(
  tx: DbOrTx,
  {
    invitationId,
    workspaceId,
    requireUnexpired = false,
  }: {
    invitationId: string
    workspaceId: string
    /** User revocation checks expiry; direct-grant cleanup may remove stale pending grants. */
    requireUnexpired?: boolean
  }
): Promise<{ revoked: boolean; invitationCancelled: boolean }> {
  const [pending] = await tx
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(invitation.id, invitationId), eq(invitation.status, 'pending')))
    .for('update')
    .limit(1)
  if (!pending) return { revoked: false, invitationCancelled: false }

  const removed = await tx
    .delete(invitationWorkspaceGrant)
    .where(
      and(
        eq(invitationWorkspaceGrant.invitationId, invitationId),
        eq(invitationWorkspaceGrant.workspaceId, workspaceId),
        requireUnexpired
          ? sql`exists (select 1 from ${invitation}
              where ${invitation.id} = ${invitationId}
                and ${invitation.status} = 'pending'
                and ${invitation.expiresAt} > clock_timestamp())`
          : undefined
      )
    )
    .returning({ id: invitationWorkspaceGrant.id })
  if (removed.length === 0) return { revoked: false, invitationCancelled: false }

  const [remaining] = await tx
    .select({ value: count() })
    .from(invitationWorkspaceGrant)
    .where(eq(invitationWorkspaceGrant.invitationId, invitationId))

  if ((remaining?.value ?? 0) > 0) {
    await tx
      .update(invitation)
      .set({ updatedAt: new Date() })
      .where(eq(invitation.id, invitationId))
    return { revoked: true, invitationCancelled: false }
  }

  await tx
    .update(invitation)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(eq(invitation.id, invitationId))
  return { revoked: true, invitationCancelled: true }
}
