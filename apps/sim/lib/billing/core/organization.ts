import { db } from '@sim/db'
import { member, organization, user, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { count, eq } from 'drizzle-orm'
import { readPooledOrgUsageWithinBudget } from '@/lib/billing/calculations/usage-monitor'
import { BILLING_DISPLAY_USAGE_BUDGET_MS } from '@/lib/billing/constants'
import { isOrganizationBillingBlocked } from '@/lib/billing/core/access'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { readWithinBudget } from '@/lib/billing/core/ledger-read'
import { resolveSubscriptionUsagePeriodOrDefault } from '@/lib/billing/core/reporting-period'
import { readSoftMemberUsage } from '@/lib/billing/core/reporting-usage-cache'
import type { UsageQueryPeriod } from '@/lib/billing/core/usage-log'
import { formatCredits } from '@/lib/billing/credits/conversion'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { memberSeatCount } from '@/lib/billing/organizations/seat-usage'
import { isEnterprise, isPaid } from '@/lib/billing/plan-helpers'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'
import {
  getEffectiveSeats,
  getFreeTierLimit,
  getOrgIncludedUsageDollars,
  hasUsableSubscriptionStatus,
} from '@/lib/billing/subscriptions/utils'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { countPendingSeatInvitations } from '@/lib/billing/validation/seat-management'
import { isTimeoutOrTransientDatabaseReadError } from '@/lib/db/read-retry'
import type { DbClient } from '@/lib/db/types'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('OrganizationBilling')

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100
}

interface OrganizationUsageData {
  organizationId: string
  organizationName: string
  subscriptionPlan: string
  subscriptionStatus: string
  totalSeats: number
  /** Seats committed members use; `usedSeats` adds pending invitations. */
  memberSeats: number
  usedSeats: number
  seatsCount: number
  totalCurrentUsage: number
  totalUsageLimit: number
  minimumBillingAmount: number
  averageUsagePerMember: number
  billingPeriodStart: Date | null
  billingPeriodEnd: Date | null
  membersTotal: number
  memberPagination: {
    total: number
    limit: number
    offset: number
    hasMore: boolean
  }
  membersOverLimit: number
  membersNearLimit: number
  members: MemberUsageData[]
}

interface MemberUsageData {
  userId: string
  userName: string
  userEmail: string
  currentUsage: number
  usageLimit: number
  percentUsed: number
  isOverLimit: boolean
  role: string
  joinedAt: Date
}

/**
 * Each member's usage for the organization's period, keyed by userId
 * ({@link readSoftMemberUsage}).
 */
function readOrgMemberUsage(
  organizationId: string,
  billingPeriod: UsageQueryPeriod,
  options: { userIds?: readonly string[]; budgetMs?: number; executor?: DbClient } = {}
): Promise<Map<string, number>> {
  return readSoftMemberUsage(
    { type: 'organization', id: organizationId },
    billingPeriod,
    options.userIds,
    options.budgetMs,
    options.executor
  )
}

export interface OrganizationMemberUsageSnapshot {
  billingPeriod: UsageQueryPeriod | null
  usageByUser: Map<string, number>
}

const DEFAULT_ORGANIZATION_BILLING_MEMBER_LIMIT = 50
const MAX_ORGANIZATION_BILLING_MEMBER_LIMIT = 100

/** Every member of the organization with their usage limit, for the member-limit counts. */
function readOrgMemberLimits(organizationId: string, executor: DbClient) {
  return executor
    .select({ userId: member.userId, usageLimit: userStats.currentUsageLimit })
    .from(member)
    .leftJoin(userStats, eq(userStats.userId, member.userId))
    .where(eq(member.organizationId, organizationId))
}

/** How many members are over their usage limit, and how many are within 20% of it. */
function countMembersByUsageLimit(
  members: Awaited<ReturnType<typeof readOrgMemberLimits>>,
  usageByUser: Map<string, number>
): { overLimit: number; nearLimit: number } {
  let overLimit = 0
  let nearLimit = 0
  for (const { userId, usageLimit } of members) {
    const limit = toDecimal(usageLimit ?? getFreeTierLimit())
    const usage = toDecimal(usageByUser.get(userId) ?? 0)
    if (usage.gt(limit)) overLimit++
    else if (limit.gt(0) && usage.gte(limit.times(0.8))) nearLimit++
  }
  return { overLimit, nearLimit }
}

/**
 * Resolves the organization's usage period once and returns the ledger usage
 * for only the requested actors.
 */
export async function getOrganizationMemberUsageSnapshot(
  organizationId: string,
  options: {
    executor?: DbClient
    userIds?: readonly string[]
  } = {}
): Promise<OrganizationMemberUsageSnapshot> {
  const executor = options.executor ?? db
  const subscription = await getOrganizationSubscription(organizationId, {
    executor,
    onError: 'throw',
  })
  const billingPeriod = subscription ? resolveSubscriptionUsagePeriodOrDefault(subscription) : null
  return {
    billingPeriod,
    usageByUser: billingPeriod
      ? await readOrgMemberUsage(organizationId, billingPeriod, {
          userIds: options.userIds,
          // A reporting window reads the primary, where its shared per-member prefix lives.
          executor: billingPeriod.source === 'reporting' ? db : executor,
        })
      : new Map(),
  }
}

type OrganizationBillingOverview = Omit<
  OrganizationUsageData,
  'membersOverLimit' | 'membersNearLimit'
>
type OrganizationBillingMemberPage = {
  limit?: number
  offset?: number
  /** How long each ledger sum may take; a staff view may allow longer than a display. */
  ledgerBudgetMs?: number
}

/**
 * Reads billing and usage, optionally omitting the member-limit counts, which need every member's
 * usage. Every ledger sum reads the primary within `ledgerBudgetMs`, since on a standby the
 * largest payers' sums outlast its replay delay and are cancelled; the total and an enterprise
 * reporting window's member sums go through the shared prefix caches. `executor` serves the
 * indexed reads.
 */
export function getOrganizationBillingData(
  organizationId: string,
  executor: DbClient,
  memberPage: OrganizationBillingMemberPage & { includeMemberUsageCounts: false }
): Promise<OrganizationBillingOverview | null>
export function getOrganizationBillingData(
  organizationId: string,
  executor?: DbClient,
  memberPage?: OrganizationBillingMemberPage & { includeMemberUsageCounts?: true }
): Promise<OrganizationUsageData | null>
export async function getOrganizationBillingData(
  organizationId: string,
  executor: DbClient = db,
  memberPage: OrganizationBillingMemberPage & { includeMemberUsageCounts?: boolean } = {}
): Promise<OrganizationBillingOverview | null> {
  try {
    // Get organization info
    const orgRecord = await executor
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1)

    if (orgRecord.length === 0) {
      logger.warn('Organization not found', { organizationId })
      return null
    }

    const organizationData = orgRecord[0]

    // Get organization subscription directly (referenceId = organizationId)
    const subscription = await getOrganizationSubscription(organizationId, {
      executor,
      onError: 'throw',
    })

    if (!subscription) {
      logger.warn('No subscription found for organization', { organizationId })
      return null
    }

    const billingPeriod = resolveSubscriptionUsagePeriodOrDefault(subscription)
    const limit = Math.min(
      MAX_ORGANIZATION_BILLING_MEMBER_LIMIT,
      Math.max(1, memberPage.limit ?? DEFAULT_ORGANIZATION_BILLING_MEMBER_LIMIT)
    )
    const offset = Math.max(0, memberPage.offset ?? 0)
    const [memberAggregateRows, membersWithUsage] = await Promise.all([
      executor
        .select({ total: count(), seats: memberSeatCount })
        .from(member)
        .where(eq(member.organizationId, organizationId)),
      executor
        .select({
          userId: member.userId,
          userName: user.name,
          userEmail: user.email,
          role: member.role,
          joinedAt: member.createdAt,
          currentUsageLimit: userStats.currentUsageLimit,
        })
        .from(member)
        .innerJoin(user, eq(member.userId, user.id))
        .leftJoin(userStats, eq(member.userId, userStats.userId))
        .where(eq(member.organizationId, organizationId))
        .orderBy(user.name, user.id)
        .limit(limit)
        .offset(offset),
    ])
    const memberIds = membersWithUsage.map((row) => row.userId)
    const ledgerBudgetMs = memberPage.ledgerBudgetMs ?? BILLING_DISPLAY_USAGE_BUDGET_MS
    const includeCounts = memberPage.includeMemberUsageCounts !== false
    // The counts need every member's usage, which also covers the page: one read serves both.
    const [usageByUser, totalCurrentUsage, memberLimits, pendingSeats] = await Promise.all([
      readWithinBudget(
        () =>
          readOrgMemberUsage(organizationId, billingPeriod, {
            userIds: includeCounts ? undefined : memberIds,
            budgetMs: ledgerBudgetMs,
            executor: db,
          }),
        ledgerBudgetMs
      ),
      readPooledOrgUsageWithinBudget(organizationId, subscription, billingPeriod, ledgerBudgetMs),
      // On the primary with the usage, so a fresh limit or member is never set against stale usage.
      includeCounts ? readOrgMemberLimits(organizationId, db) : null,
      countPendingSeatInvitations(organizationId, executor),
    ])
    const memberUsageCounts = memberLimits && countMembersByUsageLimit(memberLimits, usageByUser)

    const members: MemberUsageData[] = membersWithUsage.map((memberRecord) => {
      const currentUsage = usageByUser.get(memberRecord.userId) ?? 0
      const usageLimit = Number(memberRecord.currentUsageLimit || getFreeTierLimit())
      const percentUsed = usageLimit > 0 ? (currentUsage / usageLimit) * 100 : 0

      return {
        userId: memberRecord.userId,
        userName: memberRecord.userName,
        userEmail: memberRecord.userEmail,
        currentUsage,
        usageLimit,
        percentUsed: Math.round(percentUsed * 100) / 100,
        isOverLimit: currentUsage > usageLimit,
        role: memberRecord.role,
        joinedAt: memberRecord.joinedAt,
      }
    })

    const memberAggregate = memberAggregateRows[0]
    const membersTotal = memberAggregate?.total ?? 0
    // Stripe subscription quantity; `||` not `??` because 0 seats is
    // never valid for a paid sub — fall through to 1.
    const licensedSeats = subscription.seats || 1

    // UI seat count — metadata.seats on enterprise (column is always 1).
    const effectiveSeats = getEffectiveSeats(subscription)

    let minimumBillingAmount: number
    let totalUsageLimit: number

    if (isEnterprise(subscription.plan)) {
      const configuredLimit = toNumber(toDecimal(organizationData.orgUsageLimit))
      minimumBillingAmount =
        billingPolicy(subscription, subscription.sponsorship).enterprise === 'contract'
          ? configuredLimit
          : getOrgIncludedUsageDollars(subscription)
      totalUsageLimit = configuredLimit
    } else {
      minimumBillingAmount = getOrgIncludedUsageDollars(subscription)

      const configuredLimit = organizationData.orgUsageLimit
        ? toNumber(toDecimal(organizationData.orgUsageLimit))
        : null
      totalUsageLimit =
        configuredLimit !== null
          ? Math.max(configuredLimit, minimumBillingAmount)
          : minimumBillingAmount
    }

    const averageUsagePerMember = membersTotal > 0 ? totalCurrentUsage / membersTotal : 0

    const memberSeats = memberAggregate?.seats ?? 0
    const usedSeats = memberSeats + pendingSeats

    return {
      organizationId,
      organizationName: organizationData.name || '',
      subscriptionPlan: subscription.plan,
      subscriptionStatus: subscription.status || 'inactive',
      totalSeats: effectiveSeats,
      memberSeats,
      usedSeats,
      seatsCount: licensedSeats,
      totalCurrentUsage: roundCurrency(totalCurrentUsage),
      totalUsageLimit: roundCurrency(totalUsageLimit),
      minimumBillingAmount: roundCurrency(minimumBillingAmount),
      averageUsagePerMember: roundCurrency(averageUsagePerMember),
      billingPeriodStart: billingPeriod.start,
      billingPeriodEnd: billingPeriod.end,
      membersTotal,
      memberPagination: {
        total: membersTotal,
        limit,
        offset,
        hasMore: offset + members.length < membersTotal,
      },
      ...(memberUsageCounts
        ? {
            membersOverLimit: memberUsageCounts.overLimit,
            membersNearLimit: memberUsageCounts.nearLimit,
          }
        : {}),
      members,
    }
  } catch (error) {
    if (isTimeoutOrTransientDatabaseReadError(error)) {
      logger.warn('Organization billing data was not read in time', { organizationId, error })
    } else {
      logger.error('Failed to get organization billing data', { organizationId, error })
    }
    throw error
  }
}

type UsageLimitUpdate =
  { success: true; previousLimit: number | null; limit: number } | { success: false; error: string }

function storedLimit(value: string | null | undefined): number | null {
  return value == null ? null : toNumber(toDecimal(value))
}

/**
 * Sets a self-serve Enterprise customer's own usage limit. It may not fall below what the
 * contract already covers (its allowance plus prepaid credit); usage past the allowance is billed
 * as overage. The choice is stored apart from the enforced limit so the contract webhook keeps it.
 */
async function updateSelfServeEnterpriseUsageLimit(
  organizationId: string,
  newLimit: number
): Promise<UsageLimitUpdate> {
  return db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    // The contract webhook takes the same lock, so these terms are the ones it last applied.
    const subscription = await getOrganizationSubscription(organizationId, {
      executor: tx,
      onError: 'throw',
    })
    if (
      !subscription ||
      billingPolicy(subscription, subscription.sponsorship).enterprise !== 'self-serve'
    ) {
      return {
        success: false,
        error: 'Enterprise plans have fixed usage limits that cannot be changed',
      }
    }
    const includedUsage = getOrgIncludedUsageDollars(subscription)
    const [row] = await tx
      .select({
        creditBalance: organization.creditBalance,
        orgUsageLimit: organization.orgUsageLimit,
      })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
      .limit(1)
    const minimumLimit = toNumber(toDecimal(includedUsage).plus(toDecimal(row?.creditBalance)))
    if (newLimit < minimumLimit) {
      return {
        success: false,
        error: `Usage limit cannot be less than ${formatCredits(minimumLimit)} credits, your contract's included usage plus prepaid credit`,
      }
    }
    const limit = roundCurrency(newLimit).toFixed(2)
    await tx
      .update(organization)
      .set({ orgUsageLimit: limit, selfServeUsageLimit: limit, updatedAt: new Date() })
      .where(eq(organization.id, organizationId))
    logger.info('Self-serve Enterprise usage limit updated', {
      organizationId,
      newLimit,
      minimumLimit,
    })
    return {
      success: true,
      previousLimit: storedLimit(row?.orgUsageLimit),
      limit: Number(limit),
    }
  })
}

/**
 * Update organization usage limit (cap)
 */
export async function updateOrganizationUsageLimit(
  organizationId: string,
  newLimit: number
): Promise<UsageLimitUpdate> {
  try {
    // Validate the organization exists
    const orgRecord = await db
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1)

    if (orgRecord.length === 0) {
      return { success: false, error: 'Organization not found' }
    }

    // Get subscription to validate minimum
    const { subscription, policy } = await getOrganizationBillingPolicy(db, organizationId)
    if (!subscription) {
      return { success: false, error: 'No active subscription found' }
    }

    if (
      !hasUsableSubscriptionStatus(subscription.status) ||
      (await isOrganizationBillingBlocked(organizationId))
    ) {
      return { success: false, error: 'An active subscription is required to edit usage limits' }
    }

    if (policy.sponsorship) {
      return {
        success: false,
        error: 'Sponsored plans have fixed usage limits that cannot be changed',
      }
    }

    if (policy.enterprise === 'contract') {
      return {
        success: false,
        error: 'Enterprise plans have fixed usage limits that cannot be changed',
      }
    }
    if (policy.enterprise === 'self-serve') {
      return await updateSelfServeEnterpriseUsageLimit(organizationId, newLimit)
    }

    if (!isPaid(subscription.plan)) {
      return {
        success: false,
        error: 'Organization is not on a paid plan',
      }
    }

    const minimumLimit = getOrgIncludedUsageDollars(subscription)

    if (newLimit < minimumLimit) {
      return {
        success: false,
        error: `Usage limit cannot be less than your plan's ${formatCredits(minimumLimit)} included credits`,
      }
    }

    const limit = roundCurrency(newLimit).toFixed(2)
    await db
      .update(organization)
      .set({
        orgUsageLimit: limit,
        updatedAt: new Date(),
      })
      .where(eq(organization.id, organizationId))

    logger.info('Organization usage limit updated', {
      organizationId,
      newLimit,
      minimumLimit,
    })

    return {
      success: true,
      previousLimit: storedLimit(orgRecord[0].orgUsageLimit),
      limit: Number(limit),
    }
  } catch (error) {
    logger.error('Failed to update organization usage limit', {
      organizationId,
      newLimit,
      error,
    })
    return {
      success: false,
      error: 'Failed to update usage limit',
    }
  }
}

/**
 * Error-tolerant wrapper around {@link isOrganizationAdminOrOwner} for billing
 * gates: on a DB error it logs and returns false instead of throwing, so a
 * transient failure denies access rather than surfacing a 500 mid-checkout.
 * Prefer the canonical {@link isOrganizationAdminOrOwner} when a thrown error
 * should propagate.
 *
 * @param userId - The ID of the user to check
 * @param organizationId - The ID of the organization
 * @returns Promise<boolean> - True if the user is an owner or admin of the organization
 */
export async function isOrganizationOwnerOrAdmin(
  userId: string,
  organizationId: string
): Promise<boolean> {
  try {
    return await isOrganizationAdminOrOwner(userId, organizationId)
  } catch (error) {
    logger.error('Error checking organization ownership/admin status:', error)
    return false
  }
}
