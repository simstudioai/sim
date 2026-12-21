import { AuditAction, auditChanges, AuditResourceType } from '@sim/audit'
import { db, dbReplica } from '@sim/db'
import { member, organization } from '@sim/db/schema'
import { count, eq } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { setOrganizationUsageLimitAsAdmin } from '@/lib/admin/organization-usage-limit'
import { adminOrganizationOperations } from '@/lib/admin/organizations/operations'
import { requireAdminOrganization } from '@/lib/admin/records'
import { USAGE_LEDGER_STATEMENT_TIMEOUT_MS } from '@/lib/billing/constants'
import { getOrganizationBillingData } from '@/lib/billing/core/organization'
import { SPONSORED_TEAM_LIMIT_EDIT_REFUSAL } from '@/lib/billing/sponsorships/constants'
import { getOrganizationSeatAnalytics } from '@/lib/billing/validation/seat-management'
import { isBillingEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

interface OrganizationInput {
  organizationId: string
}

/** With billing off an organization is unmetered: no plan, unlimited seats and usage. */
async function getUnbilledOrganizationSummary(organizationId: string) {
  const [orgData, [memberCount]] = await Promise.all([
    requireAdminOrganization(organizationId, { id: organization.id, name: organization.name }),
    db.select({ count: count() }).from(member).where(eq(member.organizationId, organizationId)),
  ])

  return {
    organizationId: orgData.id,
    organizationName: orgData.name,
    subscriptionPlan: 'none',
    subscriptionStatus: 'none',
    totalSeats: Number.MAX_SAFE_INTEGER,
    usedSeats: memberCount?.count || 0,
    availableSeats: Number.MAX_SAFE_INTEGER,
    totalCurrentUsage: 0,
    totalUsageLimit: Number.MAX_SAFE_INTEGER,
    minimumBillingAmount: 0,
    averageUsagePerMember: 0,
    usagePercentage: 0,
    billingPeriodStart: null,
    billingPeriodEnd: null,
    membersOverLimit: 0,
    membersNearLimit: 0,
  }
}

export const getAdminOrganizationBilling = defineAdminUseCase(
  adminOrganizationOperations.getBilling,
  async ({ input }: AdminUseCaseArgs<OrganizationInput>) => {
    const { organizationId } = input
    if (!isBillingEnabled) return { data: await getUnbilledOrganizationSummary(organizationId) }

    // A staff view of one payer: allow its member sums the ledger's full bound, not a display's.
    const billing = await getOrganizationBillingData(organizationId, dbReplica, {
      ledgerBudgetMs: USAGE_LEDGER_STATEMENT_TIMEOUT_MS,
    })
    if (!billing)
      throw new OrchestrationError('not_found', 'Organization or subscription not found')

    const usagePercentage =
      billing.totalUsageLimit > 0
        ? Math.round((billing.totalCurrentUsage / billing.totalUsageLimit) * 10000) / 100
        : 0

    return {
      data: {
        organizationId: billing.organizationId,
        organizationName: billing.organizationName,
        subscriptionPlan: billing.subscriptionPlan,
        subscriptionStatus: billing.subscriptionStatus,
        totalSeats: billing.totalSeats,
        usedSeats: billing.usedSeats,
        availableSeats: billing.totalSeats - billing.usedSeats,
        totalCurrentUsage: billing.totalCurrentUsage,
        totalUsageLimit: billing.totalUsageLimit,
        minimumBillingAmount: billing.minimumBillingAmount,
        averageUsagePerMember: billing.averageUsagePerMember,
        usagePercentage,
        billingPeriodStart: billing.billingPeriodStart?.toISOString() ?? null,
        billingPeriodEnd: billing.billingPeriodEnd?.toISOString() ?? null,
        membersOverLimit: billing.membersOverLimit,
        membersNearLimit: billing.membersNearLimit,
      },
    }
  }
)

export const updateAdminOrganizationBilling = defineAdminUseCase(
  adminOrganizationOperations.updateBilling,
  async ({
    input,
    audit,
  }: AdminUseCaseArgs<OrganizationInput & { orgUsageLimit?: number | null }>) => {
    const { organizationId, orgUsageLimit } = input
    const existing = await requireAdminOrganization(organizationId, {
      name: organization.name,
    })

    if (orgUsageLimit === undefined) {
      throw new OrchestrationError('validation', 'No valid fields to update')
    }

    const newLimit = orgUsageLimit === null ? null : orgUsageLimit.toFixed(2)
    const update = await setOrganizationUsageLimitAsAdmin({
      organizationId,
      orgUsageLimit: newLimit,
    })
    if (update.outcome !== 'updated') {
      throw new OrchestrationError(
        'validation',
        `${SPONSORED_TEAM_LIMIT_EDIT_REFUSAL} with POST /api/v1/admin/dashboard/organizations/${organizationId}/credits`
      )
    }

    const changes = auditChanges(
      { orgUsageLimit: update.previousLimit && Number(update.previousLimit) },
      { orgUsageLimit: newLimit && Number(newLimit) }
    )
    if (changes.length > 0) {
      audit({
        action: AuditAction.ORGANIZATION_UPDATED,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: organizationId,
        resourceName: existing.name,
        description: `Admin API changed the usage limit of "${existing.name}"`,
        metadata: { changes },
      })
    }

    return { data: { success: true as const, orgUsageLimit: newLimit } }
  }
)

export const getAdminOrganizationSeats = defineAdminUseCase(
  adminOrganizationOperations.getSeats,
  async ({ input }: AdminUseCaseArgs<OrganizationInput>) => {
    const analytics = await getOrganizationSeatAnalytics(input.organizationId)
    if (!analytics) {
      throw new OrchestrationError('not_found', 'Organization or subscription not found')
    }
    return {
      data: {
        organizationId: analytics.organizationId,
        organizationName: analytics.organizationName,
        currentSeats: analytics.currentSeats,
        maxSeats: analytics.maxSeats,
        availableSeats: analytics.availableSeats,
        subscriptionPlan: analytics.subscriptionPlan,
        canAddSeats: analytics.canAddSeats,
        utilizationRate: analytics.utilizationRate,
      },
    }
  }
)
