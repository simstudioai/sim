import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { member, organization, user, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, count, eq } from 'drizzle-orm'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import {
  addOrganizationMemberAsAdmin,
  WorkspaceSetChangedDuringAddError,
} from '@/lib/admin/organization-membership'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import {
  asPersonalOrganizationRefusal,
  requireAdminTeamOrganization,
} from '@/lib/admin/organizations/personal'
import { toAdminMemberDetail } from '@/lib/admin/organizations/views'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminOrganization, requireAdminUser } from '@/lib/admin/records'
import { getOrganizationMemberUsageSnapshot } from '@/lib/billing/core/organization'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR } from '@/lib/workspaces/utils'

const logger = createLogger('AdminOrganizationMembers')

type AssignableRole = 'admin' | 'member'

const memberDetailColumns = {
  id: member.id,
  userId: member.userId,
  organizationId: member.organizationId,
  role: member.role,
  createdAt: member.createdAt,
  userName: user.name,
  userEmail: user.email,
  currentUsageLimit: userStats.currentUsageLimit,
  billingBlocked: userStats.billingBlocked,
}

/** The billing flags of an add that created no membership. */
const noBillingActions = { proUsageSnapshotted: false, proCancelledAtPeriodEnd: false }

export const listAdminOrganizationMembers = defineAdminUseCase(
  adminOrganizationOperations.listMembers,
  async ({ input }: AdminUseCaseArgs<AdminPageInput & { organizationId: string }>) => {
    const { organizationId, limit, offset } = input
    await requireAdminOrganization(organizationId)

    const [[{ count: total }], rows] = await Promise.all([
      db.select({ count: count() }).from(member).where(eq(member.organizationId, organizationId)),
      db
        .select(memberDetailColumns)
        .from(member)
        .innerJoin(user, eq(member.userId, user.id))
        .leftJoin(userStats, eq(member.userId, userStats.userId))
        .where(eq(member.organizationId, organizationId))
        .orderBy(member.createdAt)
        .limit(limit)
        .offset(offset),
    ])

    const { usageByUser } = await getOrganizationMemberUsageSnapshot(organizationId, {
      userIds: rows.map((row) => row.userId),
    })

    return {
      data: rows.map((row) => toAdminMemberDetail(row, usageByUser)),
      pagination: adminPagination(total, limit, offset),
    }
  }
)

export const addAdminOrganizationMember = defineAdminUseCase(
  adminOrganizationOperations.addMember,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ organizationId: string; userId: string; role: AssignableRole }>) => {
    const { organizationId, userId, role } = input
    /** A personal organization takes no member but its owner: a 409 before any lock is taken. */
    await requireAdminTeamOrganization(organizationId)

    const userData = await requireAdminUser(userId, {
      id: user.id,
      name: user.name,
      email: user.email,
    })

    /** A personal organization is retired when its owner is added, so only a team counts. */
    const [existingMember] = await db
      .select({
        id: member.id,
        role: member.role,
        createdAt: member.createdAt,
        organizationId: member.organizationId,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.userId, userId), eq(organization.kind, 'team')))
      .limit(1)

    if (existingMember) {
      if (existingMember.organizationId !== organizationId) {
        throw new OrchestrationError(
          'validation',
          'User is already a member of another organization. Users can only belong to one organization at a time.'
        )
      }
      if (existingMember.role === 'owner') {
        throw new OrchestrationError(
          'validation',
          'Cannot change the owner role via this endpoint. Use POST /api/v1/admin/organizations/[id]/transfer-ownership instead.'
        )
      }

      const existing = {
        id: existingMember.id,
        userId,
        organizationId,
        createdAt: existingMember.createdAt.toISOString(),
        userName: userData.name,
        userEmail: userData.email,
        billingActions: noBillingActions,
      }

      if (existingMember.role === role) {
        return {
          data: { ...existing, role: existingMember.role, action: 'already_member' as const },
        }
      }

      await db.update(member).set({ role }).where(eq(member.id, existingMember.id))

      recordAudit({
        workspaceId: null,
        actorId: ADMIN_API_ACTOR_ID,
        action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: organizationId,
        description: `Admin API changed organization member role to ${role}`,
        metadata: { targetUserId: userId, previousRole: existingMember.role, role },
        request,
      })

      return { data: { ...existing, role, action: 'updated' as const } }
    }

    const result = await addOrganizationMemberAsAdmin({ userId, organizationId, role }).catch(
      (error: unknown) => {
        if (error instanceof WorkspaceSetChangedDuringAddError) {
          throw new OrchestrationError(
            'validation',
            "The user's workspaces changed while adding them — retry the add."
          )
        }
        throw asPersonalOrganizationRefusal(error)
      }
    )

    const { memberId } = result.membership
    if (!result.membership.success || !memberId) {
      throw new OrchestrationError('validation', result.membership.error || 'Failed to add member')
    }
    if (result.membership.alreadyMember) {
      throw new OrchestrationError('validation', 'User is already a member of this organization')
    }

    /**
     * Team seats are billed per member, so a committed add has to grow the subscription:
     * post-commit and best-effort, like acceptance, with the drift sweep as the backstop.
     * Enterprise has a fixed allotment and is skipped inside the reconcile.
     */
    if (isBillingEnabled && !result.organizationHasFixedSeats) {
      try {
        await reconcileOrganizationSeats({ organizationId, reason: 'admin-member-added' })
      } catch (seatError) {
        logger.error('Failed to reconcile seats after admin member add', {
          userId,
          organizationId,
          error: seatError,
        })
      }
    }

    for (const limitUserId of new Set(result.usageLimitUserIds)) {
      try {
        await syncUsageLimitsFromSubscription(limitUserId)
      } catch (syncError) {
        logger.error('Failed to sync usage limits after admin member add', {
          userId: limitUserId,
          organizationId,
          error: syncError,
        })
      }
    }

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORG_MEMBER_ADDED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: `Admin API added member to organization as ${role}`,
      metadata: {
        targetUserId: userId,
        role,
        memberId,
        attachedWorkspaceIds: result.attachedWorkspaceIds,
        skippedSplitProjectWorkspaceIds: result.skippedSplitProjectWorkspaceIds,
      },
      request,
    })

    return {
      data: {
        id: memberId,
        userId,
        organizationId,
        role,
        createdAt: new Date().toISOString(),
        userName: userData.name,
        userEmail: userData.email,
        action: 'created' as const,
        billingActions: {
          proUsageSnapshotted: result.membership.billingActions.proUsageSnapshotted,
          proCancelledAtPeriodEnd: result.membership.billingActions.proCancelledAtPeriodEnd,
        },
      },
    }
  }
)

export const getAdminOrganizationMember = defineAdminUseCase(
  adminOrganizationOperations.getMember,
  async ({ input }: AdminUseCaseArgs<{ organizationId: string; memberId: string }>) => {
    const { organizationId, memberId } = input
    await requireAdminOrganization(organizationId)

    const [row] = await db
      .select(memberDetailColumns)
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .leftJoin(userStats, eq(member.userId, userStats.userId))
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Member not found')

    const { usageByUser } = await getOrganizationMemberUsageSnapshot(organizationId, {
      userIds: [row.userId],
    })

    return { data: toAdminMemberDetail(row, usageByUser) }
  }
)

async function requireOrganizationMember(organizationId: string, memberId: string) {
  await requireAdminOrganization(organizationId)
  const [existing] = await db
    .select({ id: member.id, userId: member.userId, role: member.role })
    .from(member)
    .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
    .limit(1)
  if (!existing) throw new OrchestrationError('not_found', 'Member not found')
  return existing
}

export const updateAdminOrganizationMember = defineAdminUseCase(
  adminOrganizationOperations.updateMember,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ organizationId: string; memberId: string; role: AssignableRole }>) => {
    const { organizationId, memberId, role } = input
    const existing = await requireOrganizationMember(organizationId, memberId)
    if (existing.role === 'owner') {
      throw new OrchestrationError('validation', 'Cannot change owner role')
    }

    const [updated] = await db
      .update(member)
      .set({ role })
      .where(eq(member.id, memberId))
      .returning()
      .catch((error: unknown) => {
        throw asPersonalOrganizationRefusal(error)
      })

    const [userData] = await db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, updated.userId))
      .limit(1)

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: `Admin API changed organization member role to ${role}`,
      metadata: {
        memberId,
        targetUserId: existing.userId,
        previousRole: existing.role,
        role,
      },
      request,
    })

    return {
      data: {
        id: updated.id,
        userId: updated.userId,
        organizationId: updated.organizationId,
        role: updated.role,
        createdAt: updated.createdAt.toISOString(),
        userName: userData?.name ?? '',
        userEmail: userData?.email ?? '',
      },
    }
  }
)

export const removeAdminOrganizationMember = defineAdminUseCase(
  adminOrganizationOperations.removeMember,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<{ organizationId: string; memberId: string; skipBillingLogic: boolean }>) => {
    const { organizationId, memberId } = input
    const skipBillingLogic = !isBillingEnabled || input.skipBillingLogic
    const { userId } = await requireOrganizationMember(organizationId, memberId)

    const result = await removeUserFromOrganization({
      userId,
      organizationId,
      memberId,
      actor: { type: 'system', name: 'Admin API' },
      skipBillingLogic,
    })
    deliverRunStops(result.stoppedRuns)

    if (!result.success) {
      if (
        result.error === 'Cannot remove organization owner' ||
        result.error === WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR
      ) {
        throw new OrchestrationError('validation', result.error)
      }
      if (result.error === 'Member not found') {
        throw new OrchestrationError('not_found', 'Member not found')
      }
      throw new AdminOperationFailedError(result.error || 'Failed to remove member')
    }

    recordAudit({
      workspaceId: null,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.ORG_MEMBER_REMOVED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      description: 'Admin API removed member from organization',
      metadata: { memberId, targetUserId: userId },
      request,
    })

    return {
      data: {
        success: true as const,
        memberId,
        userId,
        billingActions: {
          usageCaptured: result.billingActions.usageCaptured,
          proRestored: result.billingActions.proRestored,
          usageRestored: result.billingActions.usageRestored,
          skipBillingLogic,
        },
      },
    }
  }
)
