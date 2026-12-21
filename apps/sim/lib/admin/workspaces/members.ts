import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { permissions, user, workspaceEnvironment } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, count, eq } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminUser } from '@/lib/admin/records'
import { adminWorkspaceOperations } from '@/lib/admin/workspaces/operations'
import { requireAdminWorkspace } from '@/lib/admin/workspaces/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { syncWorkspaceEnvCredentials } from '@/lib/credentials/environment'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { assertCanHoldWorkspaceAccess } from '@/lib/organizations/members/seat-class'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { WorkspaceBillingAccountRemovalError } from '@/lib/workspaces/utils'

type PermissionLevel = 'admin' | 'write' | 'read'

const BILLING_ACCOUNT_MUST_STAY_ADMIN = 'Workspace billing account must retain admin permissions'
const BILLING_ACCOUNT_REMOVAL =
  'Cannot remove the workspace billing account. Please reassign billing first.'
const MEMBER_CHANGED = 'Workspace member changed during the update. Retry.'

const memberColumns = {
  id: permissions.id,
  userId: permissions.userId,
  permissionType: permissions.permissionType,
  createdAt: permissions.createdAt,
  updatedAt: permissions.updatedAt,
  userName: user.name,
  userEmail: user.email,
  userImage: user.image,
}

function toAdminWorkspaceMember(
  workspaceId: string,
  row: {
    id: string
    userId: string
    permissionType: PermissionLevel
    createdAt: Date
    updatedAt: Date
    userName: string
    userEmail: string
    userImage: string | null
  }
) {
  return {
    id: row.id,
    workspaceId,
    userId: row.userId,
    permissions: row.permissionType,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    userName: row.userName,
    userEmail: row.userEmail,
    userImage: row.userImage,
  }
}

function workspaceMembership(workspaceId: string) {
  return and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, workspaceId))
}

/** The workspace's billed account, from the same lookup that 404s a missing workspace. */
async function requireWorkspaceBilledAccount(workspaceId: string) {
  return (await requireAdminWorkspace(workspaceId, { includeArchived: false })).billedAccountUserId
}

/**
 * Revokes the user's access and records the removal, answering a membership that changed since it
 * was read as not found and a refused billing-account removal as the caller's 400.
 */
async function removeMembership({
  workspaceId,
  userId,
  permissionId,
  auditMetadata,
  request,
}: {
  workspaceId: string
  userId: string
  permissionId: string
  auditMetadata: Record<string, string>
  request: AdminUseCaseArgs<unknown>['request']
}) {
  const removed = await db
    .transaction(async (tx) => {
      const result = await revokeWorkspaceAccessTx(tx, {
        workspaceId,
        userId,
        expectedPermissionId: permissionId,
      })
      if (!result.revoked) {
        if (result.reason === 'membership-changed') return null
        throw new WorkspaceBillingAccountRemovalError()
      }
      return result
    })
    .catch((error: unknown) => {
      if (error instanceof WorkspaceBillingAccountRemovalError) {
        throw new OrchestrationError('validation', error.message)
      }
      throw error
    })
  if (!removed) throw new OrchestrationError('not_found', 'Workspace member not found')
  deliverRunStops(removed.stoppedRuns)

  recordAudit({
    workspaceId,
    actorId: ADMIN_API_ACTOR_ID,
    action: AuditAction.MEMBER_REMOVED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: workspaceId,
    description: 'Admin API removed member from workspace',
    metadata: auditMetadata,
    request,
  })
}

export const listAdminWorkspaceMembers = defineAdminUseCase(
  adminWorkspaceOperations.listMembers,
  async ({ input }: AdminUseCaseArgs<AdminPageInput & { workspaceId: string }>) => {
    const { workspaceId, limit, offset } = input
    await requireAdminWorkspace(workspaceId, { includeArchived: false })

    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(permissions).where(workspaceMembership(workspaceId)),
      db
        .select(memberColumns)
        .from(permissions)
        .innerJoin(user, eq(permissions.userId, user.id))
        .where(workspaceMembership(workspaceId))
        .orderBy(permissions.createdAt)
        .limit(limit)
        .offset(offset),
    ])
    return {
      data: rows.map((row) => toAdminWorkspaceMember(workspaceId, row)),
      pagination: adminPagination(total, limit, offset),
    }
  }
)

export const addAdminWorkspaceMember = defineAdminUseCase(
  adminWorkspaceOperations.addMember,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ workspaceId: string; userId: string; permissions: PermissionLevel }>) => {
    const { workspaceId, userId, permissions: permissionLevel } = input
    const billedAccountUserId = await requireWorkspaceBilledAccount(workspaceId)

    if (billedAccountUserId === userId && permissionLevel !== 'admin') {
      throw new OrchestrationError('validation', BILLING_ACCOUNT_MUST_STAY_ADMIN)
    }

    const userData = await requireAdminUser(userId, {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
    })
    const toMember = (row: {
      id: string
      permissionType: PermissionLevel
      createdAt: Date
      updatedAt: Date
    }) =>
      toAdminWorkspaceMember(workspaceId, {
        ...row,
        userId,
        userName: userData.name,
        userEmail: userData.email,
        userImage: userData.image,
      })

    const [existing] = await db
      .select({
        id: permissions.id,
        permissionType: permissions.permissionType,
        createdAt: permissions.createdAt,
        updatedAt: permissions.updatedAt,
      })
      .from(permissions)
      .where(and(eq(permissions.userId, userId), workspaceMembership(workspaceId)))
      .limit(1)

    if (existing) {
      if (existing.permissionType === permissionLevel) {
        return { data: { ...toMember(existing), action: 'already_member' as const } }
      }

      const now = new Date()
      /**
       * Conditional on the row read above still existing: a concurrent removal between that read
       * and this write would otherwise match nothing and be reported as a successful update.
       */
      const updated = await db
        .update(permissions)
        .set({ permissionType: permissionLevel, updatedAt: now })
        .where(eq(permissions.id, existing.id))
        .returning({ id: permissions.id })
      if (updated.length === 0) throw new OrchestrationError('conflict', MEMBER_CHANGED)

      recordAudit({
        workspaceId,
        actorId: ADMIN_API_ACTOR_ID,
        action: AuditAction.MEMBER_ROLE_CHANGED,
        resourceType: AuditResourceType.WORKSPACE,
        resourceId: workspaceId,
        description: `Admin API changed workspace member permissions to ${permissionLevel}`,
        metadata: {
          targetUserId: userId,
          previousPermissions: existing.permissionType,
          permissions: permissionLevel,
        },
        request,
      })

      return {
        data: {
          ...toMember({ ...existing, permissionType: permissionLevel, updatedAt: now }),
          action: 'updated' as const,
        },
      }
    }

    const now = new Date()
    const permissionId = generateId()
    /**
     * The existence read above is unlocked, so two concurrent adds for the same user both reach
     * here. Conflicting on the uniqueness constraint settles it as the requested role instead of
     * failing the loser with a 500 for a request that did what it asked.
     */
    const [written] = await db.transaction(async (tx) => {
      await assertCanHoldWorkspaceAccess(tx, workspaceId, userId)
      return tx
        .insert(permissions)
        .values({
          id: permissionId,
          userId,
          entityType: 'workspace',
          entityId: workspaceId,
          permissionType: permissionLevel,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [permissions.userId, permissions.entityType, permissions.entityId],
          set: { permissionType: permissionLevel, updatedAt: now },
        })
        .returning({ id: permissions.id, createdAt: permissions.createdAt })
    })

    /** A returned id we did not mint means the conflict branch amended an existing membership. */
    const wasCreated = written?.id === permissionId
    recordAudit({
      workspaceId,
      actorId: ADMIN_API_ACTOR_ID,
      action: wasCreated ? AuditAction.MEMBER_ADDED : AuditAction.MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: workspaceId,
      description: wasCreated
        ? `Admin API added member to workspace with ${permissionLevel} permissions`
        : `Admin API changed workspace member permissions to ${permissionLevel}`,
      metadata: { targetUserId: userId, permissions: permissionLevel },
      request,
    })

    const [envRow] = await db
      .select({ variables: workspaceEnvironment.variables })
      .from(workspaceEnvironment)
      .where(eq(workspaceEnvironment.workspaceId, workspaceId))
      .limit(1)
    const envKeys = Object.keys((envRow?.variables as Record<string, string>) || {})
    if (envKeys.length > 0) {
      await syncWorkspaceEnvCredentials({ workspaceId, envKeys, actingUserId: userId })
    }

    return {
      data: {
        ...toMember({
          id: written?.id ?? permissionId,
          permissionType: permissionLevel,
          createdAt: written?.createdAt ?? now,
          updatedAt: now,
        }),
        action: wasCreated ? ('created' as const) : ('updated' as const),
      },
    }
  }
)

export const removeAdminWorkspaceMemberByUser = defineAdminUseCase(
  adminWorkspaceOperations.removeMemberByUser,
  async ({ input, request }: AdminUseCaseArgs<{ workspaceId: string; userId: string }>) => {
    const { workspaceId, userId } = input
    if ((await requireWorkspaceBilledAccount(workspaceId)) === userId) {
      throw new OrchestrationError('validation', BILLING_ACCOUNT_REMOVAL)
    }

    const [existing] = await db
      .select({ id: permissions.id })
      .from(permissions)
      .where(and(eq(permissions.userId, userId), workspaceMembership(workspaceId)))
      .limit(1)
    if (!existing) throw new OrchestrationError('not_found', 'Workspace member not found')

    await removeMembership({
      workspaceId,
      userId,
      permissionId: existing.id,
      auditMetadata: { targetUserId: userId },
      request,
    })

    return { data: { removed: true as const, userId, workspaceId } }
  }
)

export const getAdminWorkspaceMember = defineAdminUseCase(
  adminWorkspaceOperations.getMember,
  async ({ input }: AdminUseCaseArgs<{ workspaceId: string; memberId: string }>) => {
    const { workspaceId, memberId } = input
    await requireAdminWorkspace(workspaceId, { includeArchived: false })

    const [row] = await db
      .select(memberColumns)
      .from(permissions)
      .innerJoin(user, eq(permissions.userId, user.id))
      .where(and(eq(permissions.id, memberId), workspaceMembership(workspaceId)))
      .limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Workspace member not found')

    return { data: toAdminWorkspaceMember(workspaceId, row) }
  }
)

export const updateAdminWorkspaceMember = defineAdminUseCase(
  adminWorkspaceOperations.updateMember,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ workspaceId: string; memberId: string; permissions: PermissionLevel }>) => {
    const { workspaceId, memberId, permissions: permissionLevel } = input
    const billedAccountUserId = await requireWorkspaceBilledAccount(workspaceId)

    const [existing] = await db
      .select({
        id: permissions.id,
        userId: permissions.userId,
        permissionType: permissions.permissionType,
        createdAt: permissions.createdAt,
      })
      .from(permissions)
      .where(and(eq(permissions.id, memberId), workspaceMembership(workspaceId)))
      .limit(1)
    if (!existing) throw new OrchestrationError('not_found', 'Workspace member not found')

    if (billedAccountUserId === existing.userId && permissionLevel !== 'admin') {
      throw new OrchestrationError('validation', BILLING_ACCOUNT_MUST_STAY_ADMIN)
    }

    const now = new Date()
    /** Conditional on the row read above still existing, as in the add path. */
    const updated = await db
      .update(permissions)
      .set({ permissionType: permissionLevel, updatedAt: now })
      .where(eq(permissions.id, memberId))
      .returning({ id: permissions.id })
    if (updated.length === 0) throw new OrchestrationError('conflict', MEMBER_CHANGED)

    const [userData] = await db
      .select({ name: user.name, email: user.email, image: user.image })
      .from(user)
      .where(eq(user.id, existing.userId))
      .limit(1)

    recordAudit({
      workspaceId,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: workspaceId,
      description: `Admin API changed workspace member permissions to ${permissionLevel}`,
      metadata: {
        memberId,
        targetUserId: existing.userId,
        previousPermissions: existing.permissionType,
        permissions: permissionLevel,
      },
      request,
    })

    return {
      data: toAdminWorkspaceMember(workspaceId, {
        ...existing,
        permissionType: permissionLevel,
        updatedAt: now,
        userName: userData?.name ?? '',
        userEmail: userData?.email ?? '',
        userImage: userData?.image ?? null,
      }),
    }
  }
)

export const removeAdminWorkspaceMember = defineAdminUseCase(
  adminWorkspaceOperations.removeMember,
  async ({ input, request }: AdminUseCaseArgs<{ workspaceId: string; memberId: string }>) => {
    const { workspaceId, memberId } = input
    const billedAccountUserId = await requireWorkspaceBilledAccount(workspaceId)

    const [existing] = await db
      .select({ id: permissions.id, userId: permissions.userId })
      .from(permissions)
      .where(and(eq(permissions.id, memberId), workspaceMembership(workspaceId)))
      .limit(1)
    if (!existing) throw new OrchestrationError('not_found', 'Workspace member not found')

    if (billedAccountUserId === existing.userId) {
      throw new OrchestrationError('validation', BILLING_ACCOUNT_REMOVAL)
    }

    await removeMembership({
      workspaceId,
      userId: existing.userId,
      permissionId: existing.id,
      auditMetadata: { memberId, targetUserId: existing.userId },
      request,
    })

    return {
      data: { removed: true as const, memberId, userId: existing.userId, workspaceId },
    }
  }
)
