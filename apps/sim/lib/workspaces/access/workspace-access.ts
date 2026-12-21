import { member, permissions, workspace } from '@sim/db/schema'
import {
  type PermissionType,
  resolveEffectiveWorkspacePermission,
} from '@sim/platform-authz/workspace'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { clearDepartedUnlimitedOverridesTx } from '@/lib/billing/organizations/member-limits'
import { revokeWorkspaceCredentialMembershipsTx } from '@/lib/credentials/access'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  findWorkspacesWithLiveRunsTx,
  stopLiveRunsTx,
  type StoppedRun,
} from '@/lib/mothership/async-runs/repository'
import { lockProjectsForResourceDepartureTx } from '@/lib/projects/resource-handoff'
import { removeWorkspaceSkillMembershipsTx } from '@/lib/skills/access'
import { reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx } from '@/lib/workspaces/resource-handoff'
import {
  transferWorkspaceOwnershipToBilledAccountForMemberRemovalTx,
  WorkspaceBillingAccountRemovalError,
} from '@/lib/workspaces/utils'

/**
 * Workspace access as a shared domain primitive.
 *
 * The permission row is only part of the story — removing someone also has to
 * reassign what they own and drop the credential and skill memberships that
 * dangle otherwise. That sequence lived inline in the members route; directory
 * deprovisioning needs the same one, and a second copy is where the two would
 * drift.
 */

/** Ordering used to decide whether an existing grant already suffices. */
const PERMISSION_RANK: Record<PermissionType, number> = { read: 1, write: 2, admin: 3 }

export function permissionRank(permission: PermissionType): number {
  return PERMISSION_RANK[permission]
}

export type GrantWorkspaceAccessOutcome = 'granted' | 'raised' | 'unchanged'

/**
 * Grants a user access to a workspace, never lowering an existing grant.
 *
 * A directory group says what access someone should have at minimum. Someone
 * who was deliberately promoted to workspace admin should not be demoted by the
 * next sync of a group that grants write.
 */
export async function grantWorkspaceAccessTx(
  tx: DbOrTx,
  params: { workspaceId: string; userId: string; permission: PermissionType }
): Promise<GrantWorkspaceAccessOutcome> {
  /**
   * Insert first and let the unique index on (user, entity) decide. A read
   * followed by an insert would let two concurrent grants both see "absent" and
   * one of them fail on the index; this way the loser falls through to the
   * comparison below against the row that won.
   */
  const inserted = await tx
    .insert(permissions)
    .values({
      id: generateId(),
      userId: params.userId,
      entityType: 'workspace',
      entityId: params.workspaceId,
      permissionType: params.permission,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: permissions.id })
  if (inserted.length > 0) return 'granted'

  const [existing] = await tx
    .select({ id: permissions.id, permissionType: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        eq(permissions.userId, params.userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, params.workspaceId)
      )
    )
    .limit(1)
    .for('update')
  if (!existing) return 'unchanged'

  if (permissionRank(existing.permissionType) >= permissionRank(params.permission)) {
    return 'unchanged'
  }

  await tx
    .update(permissions)
    .set({ permissionType: params.permission, updatedAt: new Date() })
    .where(eq(permissions.id, existing.id))
  return 'raised'
}

/**
 * Lowers a grant, but only from the level a previous automated grant set.
 *
 * A directory mapping edited from admin down to write must take effect, yet a
 * person a workspace administrator deliberately promoted must not be demoted by
 * it. The caller passes the level it last set; if the row no longer matches,
 * someone else raised it and the lowering is skipped.
 */
export async function lowerWorkspaceAccessTx(
  tx: DbOrTx,
  params: { workspaceId: string; userId: string; from: PermissionType; to: PermissionType }
): Promise<'lowered' | 'unchanged'> {
  const updated = await tx
    .update(permissions)
    .set({ permissionType: params.to, updatedAt: new Date() })
    .where(
      and(
        eq(permissions.userId, params.userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, params.workspaceId),
        eq(permissions.permissionType, params.from)
      )
    )
    .returning({ id: permissions.id })
  return updated.length > 0 ? 'lowered' : 'unchanged'
}

export type RevokeWorkspaceAccessResult =
  /**
   * `ownershipTransferred` is true when the departing user owned the workspace and it moved to
   * the billed account. `stoppedRuns` are the user's Chat runs there, stopped in this
   * transaction when no access remains (see {@link stopRunsWithoutWorkspaceAccessTx}); deliver
   * them with `deliverRunStops` after commit.
   */
  | { revoked: true; ownershipTransferred: boolean; stoppedRuns: StoppedRun[] }
  /** Workspace IDs whose shared resources or ownership lack a successor; access remains unchanged. */
  | { revoked: false; reason: 'unresolved-workflows'; unresolvedWorkspaceIds: string[] }
  /** The requested membership no longer exists; a replacement grant must remain untouched. */
  | { revoked: false; reason: 'membership-changed' }

/** Reassigns shared resources and workspace ownership before revoking access in the same transaction. */
export async function revokeWorkspaceAccessTx(
  tx: DbTransaction,
  params: {
    workspaceId: string
    userId: string
    expectedPermissionId?: string
    /**
     * Leaves the user's runs to a caller that changes more access in this transaction and
     * stops runs once that access is final; `stoppedRuns` is then empty.
     */
    deferRunStops?: boolean
  }
): Promise<RevokeWorkspaceAccessResult> {
  await lockProjectsForResourceDepartureTx(tx, [params.workspaceId])
  if (params.expectedPermissionId !== undefined) {
    /** Match the handoff's workspace-before-grant lock order before validating the selected row. */
    await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, params.workspaceId))
      .for('no key update')
    const [selectedGrant] = await tx
      .select({ id: permissions.id })
      .from(permissions)
      .where(
        and(
          eq(permissions.id, params.expectedPermissionId),
          eq(permissions.userId, params.userId),
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, params.workspaceId)
        )
      )
      .for('update')
    if (!selectedGrant) return { revoked: false, reason: 'membership-changed' }
  }

  const reassignment = await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
    tx,
    workspaceIds: [params.workspaceId],
    departingUserId: params.userId,
  })
  if (reassignment.unresolved.length > 0) {
    return {
      revoked: false,
      reason: 'unresolved-workflows',
      unresolvedWorkspaceIds: reassignment.unresolved,
    }
  }

  // The handoff above already refused an owner without a successor, under the workspace row lock.
  const ownershipTransferred = await transferWorkspaceOwnershipToBilledAccountForMemberRemovalTx({
    tx,
    workspaceId: params.workspaceId,
    departingUserId: params.userId,
  })

  await tx
    .delete(permissions)
    .where(
      and(
        eq(permissions.userId, params.userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, params.workspaceId),
        params.expectedPermissionId !== undefined
          ? eq(permissions.id, params.expectedPermissionId)
          : undefined
      )
    )

  await revokeWorkspaceCredentialMembershipsTx(tx, params.workspaceId, params.userId)
  await removeWorkspaceSkillMembershipsTx(tx, params.workspaceId, params.userId)
  const [{ organizationId } = { organizationId: null }] = await tx
    .select({ organizationId: workspace.organizationId })
    .from(workspace)
    .where(eq(workspace.id, params.workspaceId))
    .limit(1)
  if (organizationId) await clearDepartedUnlimitedOverridesTx(tx, organizationId, params.userId)
  const stoppedRuns = params.deferRunStops
    ? []
    : await stopRunsWithoutWorkspaceAccessTx(tx, params.userId, [params.workspaceId])

  return { revoked: true, ownershipTransferred, stoppedRuns }
}

/**
 * Stops the user's live Chat runs in each of these workspaces where they hold no effective
 * access any more. An organization admin keeps derived access without an explicit grant, so
 * withdrawing a grant or a role ends runs only where access actually ended.
 */
export async function stopRunsWithoutWorkspaceAccessTx(
  tx: DbTransaction,
  userId: string,
  workspaceIds: string[]
): Promise<StoppedRun[]> {
  /** Access is checked only where a run could be ended, not across a whole organization. */
  const withRuns = await findWorkspacesWithLiveRunsTx(tx, userId, workspaceIds)
  if (withRuns.length === 0) return []
  const owners = await tx
    .select({ id: workspace.id, organizationId: workspace.organizationId })
    .from(workspace)
    .where(inArray(workspace.id, withRuns))
  const lost: string[] = []
  for (const { id, organizationId } of owners) {
    if (!(await resolveEffectiveWorkspacePermission(userId, id, organizationId, tx))) lost.push(id)
  }
  return stopLiveRunsTx(tx, { userId, workspaceIds: lost })
}

/** The permission a user currently holds on a workspace, if any. */
export async function readWorkspacePermission(
  tx: DbOrTx,
  params: { workspaceId: string; userId: string }
): Promise<PermissionType | null> {
  const [row] = await tx
    .select({ permissionType: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        eq(permissions.userId, params.userId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, params.workspaceId)
      )
    )
    .limit(1)
  return row?.permissionType ?? null
}

/**
 * Takes back workspace access held by Search-only members of the organization that owns the
 * workspace, handing on what they own there. For a change that brings the two together: a person
 * with access joining as Search-only, or a workspace shared with one moving into the organization.
 *
 * Their Chat runs are left alone: every call a run makes is authorized again, and is now refused.
 */
export async function revokeSearchOnlyMemberAccessTx(
  tx: DbTransaction,
  params: { organizationId: string; userId?: string; workspaceIds?: string[] }
): Promise<void> {
  if (params.workspaceIds?.length === 0) return
  const held = await tx
    .select({ workspaceId: workspace.id, userId: member.userId })
    .from(member)
    .innerJoin(
      permissions,
      and(eq(permissions.userId, member.userId), eq(permissions.entityType, 'workspace'))
    )
    .innerJoin(
      workspace,
      and(
        eq(workspace.id, permissions.entityId),
        eq(workspace.organizationId, member.organizationId)
      )
    )
    .where(
      and(
        eq(member.organizationId, params.organizationId),
        eq(member.seatClass, 'search'),
        params.userId ? eq(member.userId, params.userId) : undefined,
        params.workspaceIds ? inArray(workspace.id, params.workspaceIds) : undefined
      )
    )
    .orderBy(workspace.id, member.userId)
  for (const access of held) {
    const outcome = await revokeWorkspaceAccessTx(tx, { ...access, deferRunStops: true })
    if (!outcome.revoked) throw new WorkspaceBillingAccountRemovalError()
  }
}
