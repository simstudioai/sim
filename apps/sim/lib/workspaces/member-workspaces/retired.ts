import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { member, permissions, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, isNotNull, isNull, lt, not } from 'drizzle-orm'
import {
  acquireOrganizationUserMutationLocks,
  acquireOrgMembershipLock,
} from '@/lib/billing/organizations/membership'
import { memberUsesSeat } from '@/lib/billing/organizations/seat-usage'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { assertSeatClassAllowsWorkspaces } from '@/lib/organizations/members/seat-class'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { handOverRetiredWorkspacesTx } from '@/lib/workspaces/member-workspaces/handover'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import type { WorkspaceArchiveActor } from '@/lib/workspaces/retirement/outcomes'
import {
  hasRetiredMemberWorkspace,
  keptForMember,
  RETIRED_WORKSPACE_RETENTION_MS,
} from '@/lib/workspaces/retirement/state'

const logger = createLogger('RetiredWorkspaces')

/**
 * Candidates the daily sweep reads per run, oldest first. Wider than a run usually archives, so a
 * few that keep failing never hold back the rest; the time budget bounds the run.
 */
const ARCHIVE_CANDIDATE_LIMIT = 200
/** The sweep stops starting archives after this long, inside the cron's request timeout. */
const ARCHIVE_TIME_BUDGET_MS = 90_000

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
    .for('no key update')
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Retired workspace not found')
  return row
}

async function findRetiredWorkspace(organizationId: string, workspaceId: string) {
  const [row] = await db
    .select({ id: workspace.id, name: workspace.name })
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
 * no-op unless they are a member with a seat again and theirs is still retired. Returns whether it
 * restored.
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
      .where(
        and(eq(member.organizationId, organizationId), eq(member.userId, userId), memberUsesSeat)
      )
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
        .select({ name: user.name, email: user.email, seatClass: member.seatClass })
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
      assertSeatClassAllowsWorkspaces(recipient.seatClass)
      const departedUserId = await retiredWorkspaceMember(tx, organizationId, workspaceId)
      /** Handed to someone other than its member, what they left in it is handed over first. */
      if (departedUserId !== userId) await handOverRetiredWorkspacesTx(tx, [workspaceId])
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

/** Archives a workspace retired before `retiredBefore`, as long as it still is under its lock. */
async function archiveRetiredWorkspace(
  workspaceId: string,
  retiredBefore: Date,
  requestId: string,
  actor: WorkspaceArchiveActor,
  isStillDue?: (tx: DbTransaction) => Promise<boolean>
) {
  return archiveWorkspace(workspaceId, {
    requestId,
    retiredBefore,
    actor,
    isStillDue,
    deliverStops: deliverRunStops,
  })
}

/** Deletes a retired workspace now instead of at the end of its retention window. */
export const deleteRetiredWorkspace = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.delete,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<{ organizationId: string; workspaceId: string }>) {
    /** `requireRetired` is the guard: the archive re-reads the workspace under its row lock. */
    const retired = await findRetiredWorkspace(input.organizationId, input.workspaceId)
    const result = await archiveRetiredWorkspace(
      retired.id,
      new Date(),
      `retired-workspace-delete-${retired.id}`,
      { kind: 'user', id: context.userId }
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
 * Whether nobody the workspace is kept for is in the organization, held until commit: a join, a
 * seat change and a departure all take this lock, and none of them writes the workspace row before
 * a restore does.
 */
async function holdMemberAbsent(tx: DbTransaction, workspaceId: string): Promise<boolean> {
  const [row] = await tx
    .select({ organizationId: workspace.organizationId, memberUserId: workspace.memberUserId })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!row?.organizationId || !row.memberUserId) return true
  await acquireOrgMembershipLock(tx, row.memberUserId, row.organizationId)
  const [present] = await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, row.organizationId), eq(member.userId, row.memberUserId)))
    .limit(1)
  return !present
}

/**
 * Archives workspaces retired for longer than the retention window, oldest first. Each one is
 * archived on its own, so one failure leaves the rest to finish and is retried the next day. One
 * whose member is in the organization never expires.
 */
export async function archiveExpiredRetiredWorkspaces(
  now: Date = new Date()
): Promise<{ archived: number; failed: number }> {
  const cutoff = new Date(now.getTime() - RETIRED_WORKSPACE_RETENTION_MS)
  const expired = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        isNotNull(workspace.retiredAt),
        lt(workspace.retiredAt, cutoff),
        isNull(workspace.archivedAt),
        not(keptForMember)
      )
    )
    .orderBy(asc(workspace.retiredAt))
    .limit(ARCHIVE_CANDIDATE_LIMIT)

  const stopAt = Date.now() + ARCHIVE_TIME_BUDGET_MS
  let archived = 0
  let failed = 0
  for (const { id } of expired) {
    if (Date.now() >= stopAt) break
    try {
      const result = await archiveRetiredWorkspace(
        id,
        cutoff,
        `retired-workspace-expiry-${id}`,
        { kind: 'system' },
        (tx) => holdMemberAbsent(tx, id)
      )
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
