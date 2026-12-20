import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { organization, permissionGroup, permissionGroupMember, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { count, eq, inArray } from 'drizzle-orm'
import { adminAccessControlOperations } from '@/lib/admin/access-control/operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminPagination } from '@/lib/admin/pagination'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withLockTimeout } from '@/lib/db/advisory-locks'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'

const logger = createLogger('AdminAccessControl')

/** How long the bulk delete waits for the organization and permission-group locks. */
const LOCK_WAIT_TIMEOUT_MS = 5_000

/** Every permission group, or one organization's, with its member count. Unpaginated. */
export const listAdminPermissionGroups = defineAdminUseCase(
  adminAccessControlOperations.list,
  async ({ input }: AdminUseCaseArgs<{ organizationId?: string }>) => {
    const baseQuery = db
      .select({
        id: permissionGroup.id,
        organizationId: permissionGroup.organizationId,
        organizationName: organization.name,
        name: permissionGroup.name,
        description: permissionGroup.description,
        isDefault: permissionGroup.isDefault,
        createdAt: permissionGroup.createdAt,
        createdByUserId: permissionGroup.createdBy,
        createdByEmail: user.email,
      })
      .from(permissionGroup)
      .leftJoin(organization, eq(permissionGroup.organizationId, organization.id))
      .leftJoin(user, eq(permissionGroup.createdBy, user.id))

    const groups = input.organizationId
      ? await baseQuery.where(eq(permissionGroup.organizationId, input.organizationId))
      : await baseQuery

    const groupIds = groups.map((group) => group.id)
    const memberCounts = groupIds.length
      ? await db
          .select({ id: permissionGroupMember.permissionGroupId, count: count() })
          .from(permissionGroupMember)
          .where(inArray(permissionGroupMember.permissionGroupId, groupIds))
          .groupBy(permissionGroupMember.permissionGroupId)
      : []
    const memberCountById = new Map(memberCounts.map((row) => [row.id, row.count]))

    const data = groups.map((group) => ({
      ...group,
      memberCount: memberCountById.get(group.id) ?? 0,
      createdAt: group.createdAt.toISOString(),
    }))

    return {
      data: { data, pagination: adminPagination(data.length, data.length, 0) },
    }
  }
)

interface DeletePermissionGroupsInput {
  organizationId?: string
  reason: string
}

/** Deletes an organization's permission groups, as when an enterprise plan churns. */
export const deleteAdminPermissionGroups = defineAdminUseCase(
  adminAccessControlOperations.deleteForOrganization,
  async ({ input, request }: AdminUseCaseArgs<DeletePermissionGroupsInput>) => {
    const { organizationId, reason } = input
    if (!organizationId) throw new OrchestrationError('validation', 'organizationId is required')

    /**
     * Under the organization mutation lock, then the permission-group lock, as every group write
     * takes them, so a group created or a member added meanwhile is deleted too rather than
     * surviving the churn. Not `withPermissionGroupMutation`: it refuses an organization off the
     * Enterprise plan, which is the organization this endpoint cleans up after. The lock wait is
     * bounded; the cascading delete under the locks keeps the caller's own `lock_timeout`.
     */
    const { existingGroups, membersRemoved } = await db.transaction(async (tx) => {
      await withLockTimeout(tx, LOCK_WAIT_TIMEOUT_MS, async () => {
        await acquireOrganizationMutationLock(tx, organizationId)
        await acquirePermissionGroupOrgLock(tx, organizationId, {
          lockTimeoutAlreadyBounded: true,
        })
      })
      const groups = await tx
        .select({ id: permissionGroup.id, name: permissionGroup.name })
        .from(permissionGroup)
        .where(eq(permissionGroup.organizationId, organizationId))
      if (groups.length === 0) return { existingGroups: groups, membersRemoved: 0 }

      const groupIds = groups.map((g) => g.id)
      const [memberCountResult] = await tx
        .select({ count: count() })
        .from(permissionGroupMember)
        .where(inArray(permissionGroupMember.permissionGroupId, groupIds))
      await tx.delete(permissionGroup).where(inArray(permissionGroup.id, groupIds))
      return { existingGroups: groups, membersRemoved: memberCountResult?.count ?? 0 }
    })

    if (existingGroups.length === 0) {
      return {
        data: {
          success: true as const,
          deletedCount: 0,
          membersRemoved: 0,
          message: 'No permission groups found for the given scope',
        },
      }
    }

    for (const group of existingGroups) {
      recordAudit({
        actorId: ADMIN_API_ACTOR_ID,
        action: AuditAction.PERMISSION_GROUP_DELETED,
        resourceType: AuditResourceType.PERMISSION_GROUP,
        resourceId: group.id,
        resourceName: group.name,
        description: `Admin API deleted permission group "${group.name}"`,
        metadata: { reason, organizationId },
        request,
      })
    }

    logger.info('Deleted permission groups', {
      organizationId,
      deletedCount: existingGroups.length,
      membersRemoved,
      reason,
    })

    return {
      data: {
        success: true as const,
        deletedCount: existingGroups.length,
        membersRemoved,
        reason,
      },
    }
  }
)
