import { db } from '@sim/db'
import { organization, subscription, user, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { count, eq, getTableColumns, inArray } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { requireAdminUser } from '@/lib/admin/records'
import { toAdminSubscription } from '@/lib/admin/subscriptions/views'
import { adminUserOperations } from '@/lib/admin/users/operations'
import { getHighestPrioritySubscription } from '@/lib/billing/core/subscription'
import { ensureUserStatsExists, getUserCurrentUsage } from '@/lib/billing/core/usage'
import { isOrgScopedSubscription } from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getUserTeamMembership } from '@/lib/organizations/membership-read'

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

/**
 * A user's billing, with their own and their team's subscriptions. Creates no stats row. A personal
 * organization bills its owner personally, so only a team is listed as a membership.
 */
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

    const team = await getUserTeamMembership(userId)
    const [subscriptions, [teamOrganization]] = await Promise.all([
      db
        .select()
        .from(subscription)
        .where(inArray(subscription.referenceId, team ? [userId, team.organizationId] : [userId])),
      team
        ? db
            .select({ name: organization.name })
            .from(organization)
            .where(eq(organization.id, team.organizationId))
            .limit(1)
        : [],
    ])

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
        organizationMemberships:
          team && teamOrganization
            ? [
                {
                  organizationId: team.organizationId,
                  organizationName: teamOrganization.name,
                  role: team.role,
                },
              ]
            : [],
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
  async ({ input }: AdminUseCaseArgs<UpdateUserBillingInput>) => {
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

    const teamMembership = await getUserTeamMembership(userId)

    const updateData: Partial<typeof userStats.$inferInsert> = {}
    const updated: string[] = []
    const warnings: string[] = []

    if (currentUsageLimit !== undefined) {
      if (isOrgScopedMember && teamMembership) {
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
      isTeamMember: teamMembership !== null,
    })

    return { data: { success: true as const, updated, warnings, reason } }
  }
)
