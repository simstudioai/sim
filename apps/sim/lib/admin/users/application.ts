import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { member, organization, subscription, user, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { count, eq, getTableColumns, or } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminUser } from '@/lib/admin/records'
import { toAdminSubscription } from '@/lib/admin/subscriptions/views'
import { adminUserOperations } from '@/lib/admin/users/operations'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { ensureUserStatsExists, getUserCurrentUsage } from '@/lib/billing/core/usage'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const logger = createLogger('AdminUsers')

function toAdminUser(row: typeof user.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    image: row.image,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export const listAdminUsers = defineAdminUseCase(
  adminUserOperations.list,
  async ({ input }: AdminUseCaseArgs<AdminPageInput>) => {
    const { limit, offset } = input
    const [[{ total }], users] = await Promise.all([
      db.select({ total: count() }).from(user),
      db.select().from(user).orderBy(user.name).limit(limit).offset(offset),
    ])
    return { data: users.map(toAdminUser), pagination: adminPagination(total, limit, offset) }
  }
)

export const getAdminUser = defineAdminUseCase(
  adminUserOperations.get,
  async ({ input }: AdminUseCaseArgs<{ id: string }>) => {
    return { data: toAdminUser(await requireAdminUser(input.id, getTableColumns(user))) }
  }
)

/** A user's billing, with their own and their organizations' subscriptions. Creates no stats row. */
export const getAdminUserBilling = defineAdminUseCase(
  adminUserOperations.getBilling,
  async ({ input }: AdminUseCaseArgs<{ id: string }>) => {
    const userId = input.id
    const userData = await requireAdminUser(userId, {
      id: user.id,
      name: user.name,
      email: user.email,
      stripeCustomerId: user.stripeCustomerId,
    })

    const [stats] = await db.select().from(userStats).where(eq(userStats.userId, userId)).limit(1)
    // The same attributed, refresh-adjusted usage the user sees.
    const currentUsage = await getUserCurrentUsage(userId)

    const memberOrgs = await db
      .select({
        organizationId: member.organizationId,
        organizationName: organization.name,
        role: member.role,
      })
      .from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(eq(member.userId, userId))

    const orgIds = memberOrgs.map((m) => m.organizationId)
    const subscriptions = await db
      .select()
      .from(subscription)
      .where(
        orgIds.length > 0
          ? or(
              eq(subscription.referenceId, userId),
              ...orgIds.map((orgId) => eq(subscription.referenceId, orgId))
            )
          : eq(subscription.referenceId, userId)
      )

    return {
      data: {
        userId: userData.id,
        userName: userData.name,
        userEmail: userData.email,
        stripeCustomerId: userData.stripeCustomerId,
        currentUsageLimit: stats?.currentUsageLimit ?? null,
        currentPeriodCost: currentUsage.toString(),
        lastPeriodCost: stats?.lastPeriodCost ?? null,
        billedOverageThisPeriod: stats?.billedOverageThisPeriod ?? '0',
        storageUsedBytes: stats?.storageUsedBytes ?? 0,
        billingBlocked: stats?.billingBlocked ?? false,
        lastPeriodCopilotCost: stats?.lastPeriodCopilotCost ?? null,
        subscriptions: subscriptions.map(toAdminSubscription),
        organizationMemberships: memberOrgs.map((m) => ({
          organizationId: m.organizationId,
          organizationName: m.organizationName,
          role: m.role,
        })),
      },
    }
  }
)

interface UpdateUserBillingInput {
  userId: string
  currentUsageLimit?: number | null
  billingBlocked?: boolean
  currentPeriodCost?: number
  reason?: string
}

/**
 * Sets a user's usage limit or billing block. `currentPeriodCost` is a deprecated no-op: usage is
 * the attributed usage_log ledger and cannot be adjusted here.
 */
export const updateAdminUserBilling = defineAdminUseCase(
  adminUserOperations.updateBilling,
  async ({ input, audit }: AdminUseCaseArgs<UpdateUserBillingInput>) => {
    const { userId, currentUsageLimit, billingBlocked, currentPeriodCost } = input
    const reason = input.reason || 'Admin update (no reason provided)'

    await requireAdminUser(userId)

    const [existingStats] = await db
      .select()
      .from(userStats)
      .where(eq(userStats.userId, userId))
      .limit(1)

    const userSubscription = await getHighestPrioritySubscription(userId)
    const isOrgScopedMember = isOrgScopedSubscription(userSubscription, userId)

    const [orgMembership] = await db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(1)

    const updateData: Partial<typeof userStats.$inferInsert> = {}
    const updated: string[] = []
    const warnings: string[] = []

    if (currentUsageLimit !== undefined) {
      if (isOrgScopedMember && orgMembership) {
        warnings.push(
          'User is on an org-scoped subscription. Individual limits are ignored in favor of organization limits.'
        )
      }
      if (currentUsageLimit === null) {
        updateData.currentUsageLimit = null
      } else {
        const currentUsage = await getUserCurrentUsage(userId)
        if (currentUsageLimit < currentUsage) {
          warnings.push(
            `New limit ($${currentUsageLimit.toFixed(2)}) is below current usage ($${currentUsage.toFixed(2)}). User may be immediately blocked.`
          )
        }
        updateData.currentUsageLimit = currentUsageLimit.toFixed(2)
      }
      updateData.usageLimitUpdatedAt = new Date()
      updated.push('currentUsageLimit')
    }

    if (billingBlocked !== undefined) {
      if (billingBlocked === false && existingStats?.billingBlocked === true) {
        warnings.push(
          'Unblocking user. Ensure payment issues are resolved to prevent re-blocking on next invoice.'
        )
      }
      updateData.billingBlocked = billingBlocked
      if (billingBlocked === false) updateData.billingBlockedReason = null
      updated.push('billingBlocked')
    }

    if (currentPeriodCost !== undefined) {
      warnings.push(
        'currentPeriodCost adjustments are deprecated: usage is the attributed usage_log ledger and cannot be edited here. The field was ignored.'
      )
    }

    if (updated.length === 0) {
      throw new OrchestrationError('validation', 'No valid fields to update')
    }

    // Only a valid update may create the stats row, and only through the identity-aware path,
    // which withholds the free allowance from a returning deleted identity.
    await ensureUserStatsExists(userId)
    await db.update(userStats).set(updateData).where(eq(userStats.userId, userId))

    if (orgMembership) {
      audit({
        action: AuditAction.ORG_MEMBER_USAGE_LIMIT_CHANGED,
        resourceType: AuditResourceType.USER,
        resourceId: userId,
        description: "Admin API changed a member's personal usage limit or billing block",
        metadata: {
          organizationId: orgMembership.organizationId,
          targetUserId: userId,
          reason: input.reason ?? null,
          changes: auditChanges(
            {
              currentUsageLimit:
                existingStats?.currentUsageLimit && Number(existingStats.currentUsageLimit),
              billingBlocked: existingStats?.billingBlocked ?? false,
            },
            {
              currentUsageLimit:
                updateData.currentUsageLimit && Number(updateData.currentUsageLimit),
              billingBlocked,
            }
          ),
        },
      })
    }

    logger.info('Updated user billing', {
      userId,
      updated,
      warnings,
      reason,
      previousValues: existingStats
        ? {
            currentUsageLimit: existingStats.currentUsageLimit,
            billingBlocked: existingStats.billingBlocked,
          }
        : null,
      newValues: updateData,
      isTeamMember: !!orgMembership,
    })

    return { data: { success: true as const, updated, warnings, reason } }
  }
)
