import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, isNotNull, isNull, lt } from 'drizzle-orm'
import { acquireOrganizationUserMutationLocks } from '@/lib/billing/organizations/membership'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { revokeWorkspaceCredentialMembershipsTx } from '@/lib/credentials/access'
import type { DbTransaction } from '@/lib/db/types'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { removeWorkspaceSkillMembershipsTx } from '@/lib/skills/access'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx } from '@/lib/workspaces/resource-handoff'
import {
  hasRetiredMemberWorkspace,
  RETIRED_WORKSPACE_RETENTION_DAYS,
} from '@/lib/workspaces/retirement/state'

const logger = createLogger('RetiredWorkspaces')

const RETENTION_MS = RETIRED_WORKSPACE_RETENTION_DAYS * 24 * 60 * 60 * 1000

/** Workspaces the daily sweep archives per run; the rest wait for the next day. */
const ARCHIVE_BATCH_SIZE = 20
/** The sweep stops starting archives after this long, inside the cron's request timeout. */
const ARCHIVE_TIME_BUDGET_MS = 90_000

export const retiredWorkspaceOperations = {
  // permission-group-exempt: organization administrators manage departed members' workspaces, outside any workspace group
  list: defineOrganizationOperation({
    id: 'organization.retired_workspaces.list',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: organization administrators manage departed members' workspaces, outside any workspace group
  transfer: defineOrganizationOperation({
    id: 'organization.retired_workspaces.transfer',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: organization administrators manage departed members' workspaces, outside any workspace group
  delete: defineOrganizationOperation({
    id: 'organization.retired_workspaces.delete',
    minimumRole: 'admin',
    capability: 'none',
    principalKinds: ['session'],
  }),
} as const

interface RetiredWorkspaceRow {
  id: string
  name: string
  memberUserId: string | null
  memberName: string | null
  memberEmail: string | null
  retiredAt: Date
}

function deletesAt(retiredAt: Date): Date {
  return new Date(retiredAt.getTime() + RETENTION_MS)
}

function presentRetiredWorkspace(row: RetiredWorkspaceRow) {
  return {
    id: row.id,
    name: row.name,
    member: row.memberUserId
      ? { userId: row.memberUserId, name: row.memberName, email: row.memberEmail }
      : null,
    retiredAt: row.retiredAt.toISOString(),
    deletesAt: deletesAt(row.retiredAt).toISOString(),
  }
}

/** Locks a retired workspace of the organization, or refuses with not-found. */
async function lockRetiredWorkspace(
  tx: DbTransaction,
  organizationId: string,
  workspaceId: string
): Promise<{ id: string; name: string; memberUserId: string | null }> {
  const [row] = await tx
    .select({ id: workspace.id, name: workspace.name, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNotNull(workspace.retiredAt),
        isNull(workspace.archivedAt)
      )
    )
    .for('update')
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Retired workspace not found')
  return row
}

/** The member a retired workspace of the organization belongs to, or not-found. */
async function retiredWorkspaceMember(
  tx: DbTransaction,
  organizationId: string,
  workspaceId: string
): Promise<string | null> {
  const [row] = await tx
    .select({ memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNotNull(workspace.retiredAt),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Retired workspace not found')
  return row.memberUserId
}

/** Gives `userId` the workspace back: active, theirs, and admin of it again. */
async function reactivateFor(
  tx: DbTransaction,
  workspaceId: string,
  userId: string,
  memberUserId: string | null
): Promise<void> {
  const now = new Date()
  await tx
    .update(workspace)
    .set({ retiredAt: null, memberUserId, ownerId: userId, updatedAt: now })
    .where(eq(workspace.id, workspaceId))
  await tx
    .insert(permissions)
    .values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [permissions.userId, permissions.entityType, permissions.entityId],
      set: { permissionType: 'admin', updatedAt: now },
    })
}

/**
 * Restores a returning member's retired member workspace, so they pick up where they left off. A
 * no-op unless they are a member again and theirs is still retired. Returns whether it restored.
 */
export async function restoreMemberWorkspace({
  organizationId,
  userId,
}: {
  organizationId: string
  userId: string
}): Promise<boolean> {
  /** Unlocked first, so the common case of nothing to restore takes no organization lock. */
  if (!(await hasRetiredMemberWorkspace(db, organizationId, userId))) return false
  const restoredId = await db.transaction(async (tx) => {
    await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
    const [membership] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
      .limit(1)
    if (!membership) return null
    const [retired] = await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.organizationId, organizationId),
          eq(workspace.memberUserId, userId),
          isNotNull(workspace.retiredAt),
          isNull(workspace.archivedAt)
        )
      )
      .for('update')
      .limit(1)
    if (!retired) return null
    await reactivateFor(tx, retired.id, userId, userId)
    return retired.id
  })
  if (restoredId) {
    logger.info('Restored member workspace', { organizationId, userId, workspaceId: restoredId })
  }
  return restoredId !== null
}

export const listRetiredWorkspaces = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.list,
  async execute({ input }: { input: { organizationId: string } }) {
    const rows = await db
      .select({
        id: workspace.id,
        name: workspace.name,
        memberUserId: workspace.memberUserId,
        memberName: user.name,
        memberEmail: user.email,
        retiredAt: workspace.retiredAt,
      })
      .from(workspace)
      .leftJoin(user, eq(user.id, workspace.memberUserId))
      .where(
        and(
          eq(workspace.organizationId, input.organizationId),
          isNotNull(workspace.retiredAt),
          isNull(workspace.archivedAt)
        )
      )
      .orderBy(asc(workspace.retiredAt), asc(workspace.id))
    return rows.flatMap((row) =>
      row.retiredAt ? [presentRetiredWorkspace({ ...row, retiredAt: row.retiredAt })] : []
    )
  },
})

/**
 * Hands a retired workspace to a current member of the organization as an ordinary organization
 * workspace they own. It is active again, so its schedules and triggers resume.
 */
export const transferRetiredWorkspace = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.transfer,
  async execute({
    input,
  }: {
    input: { organizationId: string; workspaceId: string; userId: string }
  }) {
    const { organizationId, workspaceId, userId } = input
    return db.transaction(async (tx) => {
      await acquireOrganizationUserMutationLocks(tx, { userId, organizationIds: [organizationId] })
      const [recipient] = await tx
        .select({ name: user.name, email: user.email })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
        .limit(1)
      if (!recipient) {
        throw new OrchestrationError(
          'validation',
          'The workspace can only be transferred to a member of the organization'
        )
      }
      const departedUserId = await retiredWorkspaceMember(tx, organizationId, workspaceId)
      /**
       * Handed to someone else, the departed member's resources, credentials and skills in it are
       * handed over now, as leaving would have done for an ordinary workspace. Before the
       * workspace row lock, in the project-then-workspace order archiving takes.
       */
      if (departedUserId && departedUserId !== userId) {
        const handoff = await reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
          tx,
          workspaceIds: [workspaceId],
          departingUserId: departedUserId,
        })
        if (handoff.unresolved.length > 0) {
          throw new OrchestrationError(
            'conflict',
            'The organization owner must be able to take over the departed member’s resources first'
          )
        }
        await revokeWorkspaceCredentialMembershipsTx(tx, [workspaceId], departedUserId)
        await removeWorkspaceSkillMembershipsTx(tx, [workspaceId], departedUserId)
      }
      const retired = await lockRetiredWorkspace(tx, organizationId, workspaceId)
      if (retired.memberUserId !== departedUserId) {
        throw new OrchestrationError('conflict', 'The workspace changed while it was transferred')
      }
      /** Back to its member if they returned; otherwise an ordinary workspace of the recipient. */
      await reactivateFor(tx, workspaceId, userId, retired.memberUserId === userId ? userId : null)
      return {
        workspace: { id: retired.id, name: retired.name },
        recipient: { userId, name: recipient.name, email: recipient.email },
        previousMemberUserId: retired.memberUserId,
      }
    })
  },
  projectAudit: ({ input, result }) => ({
    workspaceId: input.workspaceId,
    action: AuditAction.WORKSPACE_UPDATED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: input.workspaceId,
    resourceName: result.workspace.name,
    description: `Transferred retired workspace "${result.workspace.name}" to ${result.recipient.email ?? input.userId}`,
    metadata: {
      transferredTo: input.userId,
      previousMemberUserId: result.previousMemberUserId,
    },
  }),
})

/** Archives a retired workspace unless it was restored or transferred since it was read. */
async function archiveRetiredWorkspace(workspaceId: string, requestId: string) {
  return archiveWorkspace(workspaceId, {
    requestId,
    requireRetired: true,
    deliverStops: deliverRunStops,
  })
}

/** Deletes a retired workspace now instead of at the end of its retention window. */
export const deleteRetiredWorkspace = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.delete,
  async execute({ input }: { input: { organizationId: string; workspaceId: string } }) {
    const retired = await db.transaction((tx) =>
      lockRetiredWorkspace(tx, input.organizationId, input.workspaceId)
    )
    const result = await archiveRetiredWorkspace(
      retired.id,
      `retired-workspace-delete-${retired.id}`
    )
    if (!result.archived) throw new OrchestrationError('not_found', 'Retired workspace not found')
    return { id: retired.id, name: retired.name, archivedProject: result.archivedProject }
  },
  projectAudit: ({ input, result }) => ({
    workspaceId: input.workspaceId,
    action: AuditAction.WORKSPACE_DELETED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: input.workspaceId,
    resourceName: result.name,
    description: `Deleted retired workspace "${result.name}"`,
    ...(result.archivedProject ? { metadata: { archivedProject: result.archivedProject } } : {}),
  }),
})

/**
 * Archives workspaces retired for longer than the retention window, oldest first. Each one is
 * archived on its own, so one failure leaves the rest to finish and is retried the next day.
 */
export async function archiveExpiredRetiredWorkspaces(
  now: Date = new Date()
): Promise<{ archived: number; failed: number }> {
  const expired = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        isNotNull(workspace.retiredAt),
        lt(workspace.retiredAt, new Date(now.getTime() - RETENTION_MS)),
        isNull(workspace.archivedAt)
      )
    )
    .orderBy(asc(workspace.retiredAt))
    .limit(ARCHIVE_BATCH_SIZE)

  const stopAt = Date.now() + ARCHIVE_TIME_BUDGET_MS
  let archived = 0
  let failed = 0
  for (const { id } of expired) {
    if (Date.now() >= stopAt) break
    try {
      const result = await archiveRetiredWorkspace(id, `retired-workspace-expiry-${id}`)
      if (result.archived) archived++
    } catch (error) {
      failed++
      logger.error('Could not archive an expired retired workspace', {
        workspaceId: id,
        error: getErrorMessage(error),
      })
    }
  }
  return { archived, failed }
}
