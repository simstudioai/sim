import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import {
  enterpriseSeatTrueUp,
  member,
  organization,
  organizationMemberUsageLimit,
  outboxEvent,
  permissions,
  subscription,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { and, count, countDistinct, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import {
  organizationWindow,
  readDashboardHistoricalActorSpend,
  readDashboardLedgerSpend,
  readDashboardLedgerSpendByUser,
  readDashboardOrganizationWorkflowRuns,
} from '@/lib/admin/dashboard-usage'
import {
  getOrganizationUsageLimitFallbackDollars,
  getTeamOrganizationEconomics,
} from '@/lib/admin/organization-economics'
import { parseBillingConcurrencyLimit } from '@/lib/billing/concurrency-defaults'
import { getBillingConcurrencyLimit } from '@/lib/billing/concurrency-limits'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import { getOrganizationBillingPolicy } from '@/lib/billing/core/billing-policy'
import { getHighestPrioritySubscription } from '@/lib/billing/core/plan'
import {
  type ResolvedUsagePeriod,
  resolveEnterpriseReportingPeriod,
  resolveSubscriptionUsagePeriodOrDefault,
} from '@/lib/billing/core/reporting-period'
import { creditsToDollars, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { configuredEnterpriseUsageCredits } from '@/lib/billing/enterprise-credit-limits'
import {
  enterpriseMetadataSyncPayloadSchema,
  resolveEnterpriseMetadataIntent,
} from '@/lib/billing/enterprise-outbox'
import { ENTERPRISE_METADATA_SYNC_EVENT_TYPE } from '@/lib/billing/enterprise-outbox-events'
import {
  type EnterpriseProvisioningView,
  getLatestEnterpriseProvisionings,
} from '@/lib/billing/enterprise-provisioning'
import {
  parseWorkflowExecutionTimeoutSeconds,
  resolveEnterpriseWorkflowExecutionTimeoutFallbackSeconds,
} from '@/lib/billing/execution-timeout-defaults'
import {
  acquireOrganizationMutationLock,
  acquireUserBillingIdentityLock,
} from '@/lib/billing/organizations/identity-lock'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import {
  getOrganizationTransferCredentialDependencies,
  removeUserFromOrganization,
  transferOrganizationOwnership,
} from '@/lib/billing/organizations/membership'
import { reconcileOrganizationSeats } from '@/lib/billing/organizations/seats'
import { SPONSORED_TEAM_LIMIT_EDIT_REFUSAL } from '@/lib/billing/sponsorships/constants'
import { recordSponsorshipSeatsTx } from '@/lib/billing/sponsorships/lifecycle'
import {
  addSponsoredTeamCreditTx,
  measureSponsoredTeamOwed,
} from '@/lib/billing/sponsorships/team-limit'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  getPerUserMinimumLimit,
  hasPaidSubscriptionStatus,
  isEnterpriseSelfServe,
  isOrgScopedSubscription,
} from '@/lib/billing/subscriptions/utils'
import { parseEnterpriseSubscriptionMetadata } from '@/lib/billing/types'
import { toDecimal } from '@/lib/billing/utils/decimal'
import { countPendingSeatInvitations } from '@/lib/billing/validation/seat-management'
import { env } from '@/lib/core/config/env'
import { executeTransactionallyIdempotent } from '@/lib/core/idempotency/transaction'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'
import { identityHadFreeAllowance } from '@/lib/users/free-allowance'
import { joinAttachableWorkspacesWhere } from '@/lib/workspaces/organization-workspaces'

interface PaginationInput {
  search: string
  limit: number
  offset: number
}

const MAX_ADMIN_MEMBER_WORKSPACE_SELECTION = 1_000 as const

export interface AdminMutationActor {
  id: string | null
  name: string
  email: string | null
}

function metadataNumber(metadata: Record<string, unknown>, key: string): number | null {
  const value = metadata[key]
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isFinite(numeric) ? numeric : null
}

/**
 * An Enterprise contract's included usage in credits. Never derived from the organization's
 * enforced limit, which on a self-serve contract is the customer's own cap.
 */
function configuredEnterpriseUsageLimitCredits(metadata: Record<string, unknown>): number {
  return configuredEnterpriseUsageCredits(
    metadata.usageLimitCredits,
    parseEnterpriseSubscriptionMetadata(metadata)?.invoiceAmountUsd ?? 0
  )
}

async function enqueueEnterpriseMetadataIntent(
  tx: DbOrTx,
  params: {
    subscriptionId: string
    appliedMetadata: unknown
    buildDesiredMetadata: (current: Record<string, unknown>) => Record<string, unknown>
  }
): Promise<{ version: number; desiredMetadata: Record<string, unknown> }> {
  const intent = await resolveEnterpriseMetadataIntent(
    tx,
    params.subscriptionId,
    params.appliedMetadata
  )
  if (intent.hasUnappliedIntent) {
    throw new Error(
      intent.configurationUpdate?.providerAccepted
        ? 'Stripe accepted the previous Enterprise update, but Sim has not reconciled it. Retry that update before making another change.'
        : 'An Enterprise configuration update is already in progress. Wait for it to apply before making another change.'
    )
  }
  // The sponsorship keys belong to the sponsorship lifecycle sync: an intent that carried them
  // could re-mark a continued pilot as sponsored in Stripe.
  const {
    simConfigRevision: _appliedRevision,
    simConfigOperationId: _appliedOperationId,
    simConfigDeliveryRevision: _appliedDeliveryRevision,
    simConfigDeliveryAttempt: _appliedDeliveryAttempt,
    sponsored: _sponsored,
    sponsorshipEndsAt: _sponsorshipEndsAt,
    ...current
  } = {
    ...intent.desiredMetadata,
  }
  const desiredMetadata = params.buildDesiredMetadata(current)
  const version = intent.latestRevision + 1

  await enqueueOutboxEvent(tx, ENTERPRISE_METADATA_SYNC_EVENT_TYPE, {
    subscriptionId: params.subscriptionId,
    revision: version,
    deliveryRevision: 0,
    metadata: desiredMetadata,
  })
  return { version, desiredMetadata }
}

function planLabel(plan: string | null): string {
  if (!plan) return 'No plan'
  if (plan === 'enterprise') return 'Enterprise'
  if (plan === 'team_6000') return 'Pro'
  if (plan === 'team_25000') return 'Max'
  return plan
}

async function getLatestSubscription(organizationId: string) {
  const [row] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.referenceId, organizationId))
    .orderBy(
      sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
      sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
      desc(subscription.id)
    )
    .limit(1)
  return row ?? null
}

interface DashboardOrganizationSummaryInput {
  org: Pick<typeof organization.$inferSelect, 'id' | 'name' | 'orgUsageLimit' | 'creditBalance'>
  memberCount: number
  externalCollaboratorCount: number
  latestSubscription: typeof subscription.$inferSelect | null
  provisioning: EnterpriseProvisioningView | null
  owner: { id: string; name: string; email: string } | null
  usageDollars: number
  /** `null` where runs are not counted: list pages, and a detail past its run budget. */
  workflowRuns: number | null
  usagePeriod: ResolvedUsagePeriod
}

function resolveDashboardUsagePeriod(
  latestSubscription: typeof subscription.$inferSelect | null
): ResolvedUsagePeriod {
  return resolveSubscriptionUsagePeriodOrDefault(latestSubscription ?? {})
}

export function toDashboardProvisioning(view: EnterpriseProvisioningView) {
  const { usageLimitCredits, ...rest } = view
  return {
    ...rest,
    usageLimitDollars: creditsToDollars(usageLimitCredits),
  }
}

function isBillingInterval(value: string | null | undefined): value is 'month' | 'year' {
  return value === 'month' || value === 'year'
}

function buildDashboardOrganizationSummary({
  org,
  memberCount,
  externalCollaboratorCount,
  latestSubscription,
  provisioning,
  owner,
  usageDollars,
  workflowRuns,
  usagePeriod,
}: DashboardOrganizationSummaryInput) {
  const metadata = toRecord(latestSubscription?.metadata)
  const teamEconomics = getTeamOrganizationEconomics(latestSubscription ?? undefined, memberCount)
  const invoiceAmountCents = metadataNumber(metadata, 'invoiceAmountCents')
  const monthlyPrice = metadataNumber(metadata, 'monthlyPrice')
  const subscriptionInterval = latestSubscription?.billingInterval
  const usageLimitDollars = Math.max(0, Number(org.orgUsageLimit ?? 0))
  const planAllowanceDollars = teamEconomics?.planAllowanceDollars ?? null
  const reportingPeriod = usagePeriod
  const seats =
    latestSubscription?.plan === 'enterprise'
      ? Math.max(0, Math.round(metadataNumber(metadata, 'seats') ?? 0))
      : memberCount
  const concurrencyLimit =
    latestSubscription?.plan === 'enterprise'
      ? getBillingConcurrencyLimit(
          latestSubscription.plan,
          parseBillingConcurrencyLimit(metadata.concurrencyLimit)
        )
      : null
  const workflowExecutionTimeoutSeconds =
    latestSubscription?.plan === 'enterprise'
      ? (parseWorkflowExecutionTimeoutSeconds(metadata.workflowExecutionTimeoutSeconds) ??
        resolveEnterpriseWorkflowExecutionTimeoutFallbackSeconds(
          env.EXECUTION_TIMEOUT_ASYNC_ENTERPRISE
        ))
      : null

  return {
    id: org.id,
    name: org.name,
    owner,
    isActive: hasPaidSubscriptionStatus(latestSubscription?.status),
    subscriptionStatus: latestSubscription?.status ?? null,
    plan: latestSubscription?.plan ?? null,
    planLabel: planLabel(latestSubscription?.plan ?? null),
    memberCount,
    externalCollaboratorCount,
    seats,
    concurrencyLimit,
    workflowExecutionTimeoutSeconds,
    planAllowanceDollars,
    usageLimitDollars,
    effectiveUsageLimitDollars: usageLimitDollars,
    prepaidBalanceDollars: Number(org.creditBalance ?? 0),
    invoiceAmountUsd:
      latestSubscription?.plan === 'enterprise'
        ? invoiceAmountCents !== null
          ? invoiceAmountCents / 100
          : (monthlyPrice ?? null)
        : (teamEconomics?.monthlyInvoiceAmountUsd ?? null),
    billingInterval: isBillingInterval(subscriptionInterval)
      ? subscriptionInterval
      : teamEconomics
        ? ('month' as const)
        : null,
    reportingPeriod: {
      anchorDate: reportingPeriod.anchorDate,
      interval: reportingPeriod.interval,
      currentStart: reportingPeriod.start.toISOString(),
      currentEnd: reportingPeriod.end.toISOString(),
      source: reportingPeriod.source,
    },
    usage: {
      usedDollars: Math.max(0, usageDollars),
      limitDollars: usageLimitDollars,
      usedCredits: dollarsToCredits(Math.max(0, usageDollars)),
      limitCredits: dollarsToCredits(usageLimitDollars),
      workflowRuns,
    },
    provisioning: provisioning ? toDashboardProvisioning(provisioning) : null,
    subscription: latestSubscription,
  }
}

/**
 * Whether an intent changes one key. Every intent carries the full desired metadata, and Stripe
 * holds strings, so compare as delivered strings with an absent key and null alike.
 */
function changesMetadata(
  requested: Record<string, unknown>,
  applied: Record<string, unknown>,
  key: string
): boolean {
  const asDelivered = (value: unknown) => (value == null || value === '' ? null : String(value))
  return asDelivered(requested[key]) !== asDelivered(applied[key])
}

export function toDashboardConfigurationUpdate(
  intent: Awaited<ReturnType<typeof resolveEnterpriseMetadataIntent>> | null,
  prepaidBalanceDollars = 0,
  appliedMetadata: Record<string, unknown> = {}
) {
  const update = intent?.configurationUpdate
  if (!update) return null
  const metadata = update.requestedMetadata
  const terms = update.requestedTerms
  const usageLimitCredits = metadataNumber(metadata, 'usageLimitCredits')
  const seats = metadataNumber(metadata, 'seats')
  const concurrencyLimit = metadataNumber(metadata, 'concurrencyLimit')
  const workflowExecutionTimeoutSeconds = metadataNumber(
    metadata,
    'workflowExecutionTimeoutSeconds'
  )
  const requestedSeatPriceCents = changesMetadata(metadata, appliedMetadata, 'seatPriceCents')
    ? metadataNumber(metadata, 'seatPriceCents')
    : null

  return {
    id: update.id,
    status: update.status,
    requestedUsageLimitDollars:
      usageLimitCredits === null
        ? null
        : creditsToDollars(usageLimitCredits) + prepaidBalanceDollars,
    requestedReportingPeriodInterval:
      metadata.reportingPeriodInterval === 'month' || metadata.reportingPeriodInterval === 'year'
        ? metadata.reportingPeriodInterval
        : typeof metadata.reportingPeriodAnchorDate === 'string'
          ? (terms?.billingInterval ?? null)
          : null,
    requestedReportingPeriodAnchorDate:
      typeof metadata.reportingPeriodAnchorDate === 'string'
        ? metadata.reportingPeriodAnchorDate
        : null,
    requestedSeats: seats === null ? null : Math.round(seats),
    requestedSelfServe: changesMetadata(metadata, appliedMetadata, 'selfServe')
      ? metadata.selfServe === 'true'
      : null,
    requestedSeatPriceUsd: requestedSeatPriceCents === null ? null : requestedSeatPriceCents / 100,
    requestedConcurrencyLimit: concurrencyLimit === null ? null : Math.round(concurrencyLimit),
    requestedWorkflowExecutionTimeoutSeconds:
      workflowExecutionTimeoutSeconds === null ? null : Math.round(workflowExecutionTimeoutSeconds),
    providerAccepted: update.providerAccepted,
    retryable: terms === null,
    error: update.error,
  }
}

export async function listDashboardUsers({ search, limit, offset }: PaginationInput) {
  const trimmed = search.trim()
  // Mirror Better Auth's active-ban semantics: permanent bans and temporary
  // bans whose expiry is still in the future stay out of the Users dashboard,
  // while an expired temporary ban is treated as lifted. Keep this predicate
  // in the database query so pagination totals cannot leak or count hidden rows.
  const visibleUser = sql<boolean>`NOT (
    coalesce(${user.banned}, false)
    AND (
      ${user.banExpires} IS NULL
      OR ${user.banExpires} > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
    )
  )`
  const searchMatch = trimmed
    ? or(ilike(user.name, `%${trimmed}%`), ilike(user.email, `%${trimmed}%`), eq(user.id, trimmed))
    : undefined
  const where = searchMatch ? and(visibleUser, searchMatch) : visibleUser
  const [totalRow, rows] = await Promise.all([
    db.select({ total: count() }).from(user).where(where),
    db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        organizationId: organization.id,
        organizationName: organization.name,
        organizationKind: organization.kind,
      })
      .from(user)
      .leftJoin(member, eq(member.userId, user.id))
      .leftJoin(organization, eq(organization.id, member.organizationId))
      .where(where)
      .orderBy(user.name, user.email)
      .limit(limit)
      .offset(offset),
  ])
  /** A personal organization bills its owner's own plan, so only a team bills as an organization. */
  const billingOrganizationIdOf = (row: (typeof rows)[number]) =>
    row.organizationKind === 'team' ? row.organizationId : null
  const organizationIds = [...new Set(rows.flatMap((row) => billingOrganizationIdOf(row) ?? []))]
  const personalUserIds = rows.filter((row) => !billingOrganizationIdOf(row)).map((row) => row.id)
  const [organizationSubscriptions, personalSubscriptions] = await Promise.all([
    organizationIds.length === 0
      ? Promise.resolve([])
      : db
          .selectDistinctOn([subscription.referenceId])
          .from(subscription)
          .where(inArray(subscription.referenceId, organizationIds))
          .orderBy(
            subscription.referenceId,
            sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
            sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
            desc(subscription.id)
          ),
    personalUserIds.length === 0
      ? Promise.resolve([])
      : db
          .selectDistinctOn([subscription.referenceId])
          .from(subscription)
          .where(inArray(subscription.referenceId, personalUserIds))
          .orderBy(
            subscription.referenceId,
            sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
            sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
            desc(subscription.id)
          ),
  ])
  const organizationSubscriptionMap = new Map(
    organizationSubscriptions.map((row) => [row.referenceId, row])
  )
  const personalSubscriptionMap = new Map(
    personalSubscriptions.map((row) => [row.referenceId, row])
  )
  const [organizationSpend, personalSpend] = await Promise.all([
    readDashboardLedgerSpendByUser(
      organizationIds.map((organizationId) =>
        organizationWindow(
          organizationId,
          resolveDashboardUsagePeriod(organizationSubscriptionMap.get(organizationId) ?? null)
        )
      ),
      rows.map((row) => row.id)
    ),
    readDashboardLedgerSpend(
      personalUserIds.map((userId) => ({
        entity: { type: 'user' as const, id: userId },
        period: resolveDashboardUsagePeriod(personalSubscriptionMap.get(userId) ?? null),
      }))
    ),
  ])

  return {
    data: rows.map((row) => {
      const billingOrganizationId = billingOrganizationIdOf(row)
      const usageDollars = billingOrganizationId
        ? (organizationSpend.get(billingOrganizationId)?.get(row.id) ?? 0)
        : (personalSpend.get(row.id) ?? 0)
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        activeOrganization:
          row.organizationId && row.organizationName
            ? { id: row.organizationId, name: row.organizationName }
            : null,
        usageDollars,
        usageCredits: dollarsToCredits(usageDollars),
        workflowRuns: null,
      }
    }),
    pagination: {
      total: totalRow[0]?.total ?? 0,
      limit,
      offset,
      hasMore: offset + rows.length < (totalRow[0]?.total ?? 0),
    },
  }
}

async function getDashboardOrganizationSummary(organizationId: string) {
  const [[org], [memberCountRow], [externalCountRow], latestSubscription, provisionings] =
    await Promise.all([
      db.select().from(organization).where(eq(organization.id, organizationId)).limit(1),
      db.select({ value: count() }).from(member).where(eq(member.organizationId, organizationId)),
      db
        .select({ value: countDistinct(permissions.userId) })
        .from(permissions)
        .innerJoin(
          workspace,
          and(
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, workspace.id),
            eq(workspace.organizationId, organizationId)
          )
        )
        .leftJoin(
          member,
          and(eq(member.userId, permissions.userId), eq(member.organizationId, organizationId))
        )
        .where(isNull(member.id)),
      getLatestSubscription(organizationId),
      getLatestEnterpriseProvisionings([organizationId], {
        includeWorkspaceMoveFailures: true,
      }),
    ])
  if (!org) return null

  const period = resolveDashboardUsagePeriod(latestSubscription)
  const [[owner], spend] = await Promise.all([
    db
      .select({ id: user.id, name: user.name, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
      .limit(1),
    readDashboardLedgerSpend([organizationWindow(organizationId, period)]),
  ])
  return {
    ...buildDashboardOrganizationSummary({
      org,
      memberCount: memberCountRow?.value ?? 0,
      externalCollaboratorCount: externalCountRow?.value ?? 0,
      latestSubscription,
      provisioning: provisionings.get(organizationId) ?? null,
      owner: owner ?? null,
      usageDollars: spend.get(organizationId) ?? 0,
      workflowRuns: null,
      usagePeriod: period,
    }),
    usagePeriod: period,
  }
}

/** Team organizations only, as the v1 Admin API lists by default: personal ones follow a user. */
export async function listDashboardOrganizations({ search, limit, offset }: PaginationInput) {
  const trimmed = search.trim()
  const isTeam = eq(organization.kind, 'team')
  const where = trimmed
    ? and(isTeam, or(ilike(organization.name, `%${trimmed}%`), eq(organization.id, trimmed)))
    : isTeam
  const [totalRow, orgRows] = await Promise.all([
    db.select({ total: count() }).from(organization).where(where),
    db
      .select({
        id: organization.id,
        name: organization.name,
        orgUsageLimit: organization.orgUsageLimit,
        creditBalance: organization.creditBalance,
      })
      .from(organization)
      .where(where)
      .orderBy(organization.name, organization.id)
      .limit(limit)
      .offset(offset),
  ])
  const organizationIds = orgRows.map((row) => row.id)
  if (organizationIds.length === 0) {
    return {
      data: [],
      pagination: { total: totalRow[0]?.total ?? 0, limit, offset, hasMore: false },
    }
  }

  const [membershipRows, externalRows, subscriptionRows, provisionings] = await Promise.all([
    db
      .select({
        organizationId: member.organizationId,
        memberCount: count(),
        ownerId: sql<string | null>`max(${user.id}) filter (where ${member.role} = 'owner')`,
        ownerName: sql<string | null>`max(${user.name}) filter (where ${member.role} = 'owner')`,
        ownerEmail: sql<string | null>`max(${user.email}) filter (where ${member.role} = 'owner')`,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(inArray(member.organizationId, organizationIds))
      .groupBy(member.organizationId),
    db
      .select({
        organizationId: workspace.organizationId,
        externalCollaboratorCount: countDistinct(permissions.userId),
      })
      .from(permissions)
      .innerJoin(
        workspace,
        and(eq(permissions.entityType, 'workspace'), eq(permissions.entityId, workspace.id))
      )
      .leftJoin(
        member,
        and(
          eq(member.userId, permissions.userId),
          eq(member.organizationId, workspace.organizationId)
        )
      )
      .where(and(inArray(workspace.organizationId, organizationIds), isNull(member.id)))
      .groupBy(workspace.organizationId),
    db
      .selectDistinctOn([subscription.referenceId])
      .from(subscription)
      .where(inArray(subscription.referenceId, organizationIds))
      .orderBy(
        subscription.referenceId,
        sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
        sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
        desc(subscription.id)
      ),
    getLatestEnterpriseProvisionings(organizationIds),
  ])

  const membershipsByOrganization = new Map(membershipRows.map((row) => [row.organizationId, row]))
  const externalCountByOrganization = new Map(
    externalRows.flatMap((row) =>
      row.organizationId ? [[row.organizationId, row.externalCollaboratorCount] as const] : []
    )
  )
  const subscriptionByOrganization = new Map(subscriptionRows.map((row) => [row.referenceId, row]))
  const organizations = orgRows.map((org) => {
    const latestSubscription = subscriptionByOrganization.get(org.id) ?? null
    return { org, latestSubscription, usagePeriod: resolveDashboardUsagePeriod(latestSubscription) }
  })
  const spendByOrganization = await readDashboardLedgerSpend(
    organizations.map(({ org, usagePeriod }) => organizationWindow(org.id, usagePeriod))
  )
  const data = organizations.map(({ org, latestSubscription, usagePeriod }) => {
    const membership = membershipsByOrganization.get(org.id)
    const owner =
      membership?.ownerId && membership.ownerName && membership.ownerEmail
        ? {
            id: membership.ownerId,
            name: membership.ownerName,
            email: membership.ownerEmail,
          }
        : null
    const { subscription: _subscription, ...summary } = buildDashboardOrganizationSummary({
      org,
      memberCount: membership?.memberCount ?? 0,
      externalCollaboratorCount: externalCountByOrganization.get(org.id) ?? 0,
      latestSubscription,
      provisioning: provisionings.get(org.id) ?? null,
      owner,
      usageDollars: spendByOrganization.get(org.id) ?? 0,
      workflowRuns: null,
      usagePeriod,
    })
    return summary
  })
  return {
    data,
    pagination: {
      total: totalRow[0]?.total ?? 0,
      limit,
      offset,
      hasMore: offset + data.length < (totalRow[0]?.total ?? 0),
    },
  }
}

/** Seat true-up windows the admin view lists, newest first. */
const ADMIN_SEAT_TRUE_UP_HISTORY = 8

/**
 * An Enterprise contract's self-serve state for the admin view: whether it is on, its seat rate,
 * the usage limit the customer chose, and its recent seat true-up windows.
 */
async function readDashboardEnterpriseSelfServe(
  organizationId: string,
  subscriptionRow: { id: string; plan: string; metadata: unknown }
) {
  const [orgRows, trueUps] = await Promise.all([
    db
      .select({ selfServeUsageLimit: organization.selfServeUsageLimit })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
    db
      .select()
      .from(enterpriseSeatTrueUp)
      .where(eq(enterpriseSeatTrueUp.subscriptionId, subscriptionRow.id))
      .orderBy(desc(enterpriseSeatTrueUp.windowStart))
      .limit(ADMIN_SEAT_TRUE_UP_HISTORY),
  ])
  const seatPriceCents = parseEnterpriseSubscriptionMetadata(
    subscriptionRow.metadata
  )?.seatPriceCents
  const customerUsageLimit = orgRows[0]?.selfServeUsageLimit
  return {
    enabled: isEnterpriseSelfServe(subscriptionRow),
    seatPriceUsd: seatPriceCents === undefined ? null : seatPriceCents / 100,
    customerUsageLimitDollars: customerUsageLimit == null ? null : Number(customerUsageLimit),
    seatTrueUps: trueUps.map((row) => ({
      windowStart: row.windowStart.toISOString(),
      windowEnd: row.windowEnd.toISOString(),
      peakExtraSeats: row.peakExtraSeats,
      seatPriceUsd: row.seatPriceCents / 100,
      amountUsd: row.amountCents === null ? null : row.amountCents / 100,
      billedAt: row.billedAt?.toISOString() ?? null,
    })),
  }
}

export async function getDashboardOrganization(
  organizationId: string,
  pagination: {
    limit: number
    memberOffset: number
    externalCollaboratorOffset: number
    workspaceOffset: number
  } = {
    limit: 50,
    memberOffset: 0,
    externalCollaboratorOffset: 0,
    workspaceOffset: 0,
  }
) {
  const summary = await getDashboardOrganizationSummary(organizationId)
  if (!summary) return null
  const { subscription: subscriptionRow, usagePeriod, ...base } = summary
  const memberQuery = () =>
    db
      .select({
        id: member.id,
        userId: user.id,
        name: user.name,
        email: user.email,
        role: member.role,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, organizationId))
      .orderBy(user.name, user.id)
  const externalCollaboratorQuery = () =>
    db
      .select({
        userId: user.id,
        name: user.name,
        email: user.email,
        workspaceCount: countDistinct(workspace.id),
      })
      .from(permissions)
      .innerJoin(user, eq(user.id, permissions.userId))
      .innerJoin(
        workspace,
        and(
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, workspace.id),
          eq(workspace.organizationId, organizationId)
        )
      )
      .leftJoin(
        member,
        and(eq(member.userId, permissions.userId), eq(member.organizationId, organizationId))
      )
      .where(isNull(member.id))
      .groupBy(user.id, user.name, user.email)
      .orderBy(user.name, user.id)
  const workspaceQuery = () =>
    db
      .select({ id: workspace.id, name: workspace.name })
      .from(workspace)
      .where(eq(workspace.organizationId, organizationId))
      .orderBy(workspace.name, workspace.id)

  const window = organizationWindow(organizationId, usagePeriod)
  const readPage = async () => {
    const [memberRows, externalRows, workspaceRows, workspaceCountRows, configurationIntent] =
      await Promise.all([
        memberQuery().limit(pagination.limit).offset(pagination.memberOffset),
        externalCollaboratorQuery()
          .limit(pagination.limit)
          .offset(pagination.externalCollaboratorOffset),
        workspaceQuery().limit(pagination.limit).offset(pagination.workspaceOffset),
        db
          .select({ value: count() })
          .from(workspace)
          .where(eq(workspace.organizationId, organizationId)),
        subscriptionRow?.plan === 'enterprise'
          ? resolveEnterpriseMetadataIntent(db, subscriptionRow.id, subscriptionRow.metadata)
          : Promise.resolve(null),
      ])
    const visibleUserIds = [
      ...new Set([
        ...memberRows.map((row) => row.userId),
        ...externalRows.map((row) => row.userId),
      ]),
    ]
    const [limitRows, spendByOrganization, historicalActorSpend] = await Promise.all([
      visibleUserIds.length === 0
        ? Promise.resolve([])
        : db
            .select({
              userId: organizationMemberUsageLimit.userId,
              limit: organizationMemberUsageLimit.usageLimit,
            })
            .from(organizationMemberUsageLimit)
            .where(
              and(
                eq(organizationMemberUsageLimit.organizationId, organizationId),
                inArray(organizationMemberUsageLimit.userId, visibleUserIds)
              )
            ),
      readDashboardLedgerSpendByUser([window], visibleUserIds),
      readDashboardHistoricalActorSpend(organizationId, usagePeriod),
    ])
    return {
      memberRows,
      externalRows,
      workspaceRows,
      workspaceCountRows,
      configurationIntent,
      limitRows,
      spendByOrganization,
      historicalActorSpend,
    }
  }
  const [workflowRuns, page, selfServe] = await Promise.all([
    readDashboardOrganizationWorkflowRuns(organizationId, usagePeriod),
    readPage(),
    subscriptionRow?.plan === 'enterprise'
      ? readDashboardEnterpriseSelfServe(organizationId, subscriptionRow)
      : Promise.resolve(null),
  ])
  const limits = new Map(page.limitRows.map((row) => [row.userId, Number(row.limit)]))
  const usageByUser = page.spendByOrganization.get(organizationId) ?? new Map<string, number>()
  const runsOf = (userId: string) => (workflowRuns ? (workflowRuns.byUser.get(userId) ?? 0) : null)
  let historicalUsedDollars = 0
  for (const cost of page.historicalActorSpend.values()) historicalUsedDollars += cost
  const workspaceTotal = page.workspaceCountRows[0]?.value ?? 0
  return {
    ...base,
    usage: { ...base.usage, workflowRuns: workflowRuns?.total ?? null },
    configurationUpdate: toDashboardConfigurationUpdate(
      page.configurationIntent,
      base.prepaidBalanceDollars,
      toRecord(subscriptionRow?.metadata)
    ),
    selfServe,
    historicalActorUsage: {
      usedDollars: historicalUsedDollars,
      usedCredits: dollarsToCredits(historicalUsedDollars),
      workflowRuns: workflowRuns?.formerActors ?? null,
      actorCount: page.historicalActorSpend.size,
    },
    members: page.memberRows.map((row) => ({
      ...row,
      usageLimitDollars: limits.get(row.userId) ?? null,
      usageDollars: usageByUser.get(row.userId) ?? 0,
      usageCredits: dollarsToCredits(usageByUser.get(row.userId) ?? 0),
      workflowRuns: runsOf(row.userId),
    })),
    externalCollaborators: page.externalRows.map((row) => ({
      ...row,
      workspaceCount: row.workspaceCount,
      usageLimitDollars: limits.get(row.userId) ?? null,
      usageDollars: usageByUser.get(row.userId) ?? 0,
      usageCredits: dollarsToCredits(usageByUser.get(row.userId) ?? 0),
      workflowRuns: runsOf(row.userId),
    })),
    workspaces: page.workspaceRows,
    memberPagination: {
      total: base.memberCount,
      limit: pagination.limit,
      offset: pagination.memberOffset,
      hasMore: pagination.memberOffset + page.memberRows.length < base.memberCount,
    },
    externalCollaboratorPagination: {
      total: base.externalCollaboratorCount,
      limit: pagination.limit,
      offset: pagination.externalCollaboratorOffset,
      hasMore:
        pagination.externalCollaboratorOffset + page.externalRows.length <
        base.externalCollaboratorCount,
    },
    workspacePagination: {
      total: workspaceTotal,
      limit: pagination.limit,
      offset: pagination.workspaceOffset,
      hasMore: pagination.workspaceOffset + page.workspaceRows.length < workspaceTotal,
    },
    subscription: subscriptionRow
      ? {
          id: subscriptionRow.id,
          plan: subscriptionRow.plan,
          status: subscriptionRow.status,
          cancelAtPeriodEnd: subscriptionRow.cancelAtPeriodEnd,
          periodStart: subscriptionRow.periodStart?.toISOString() ?? null,
          periodEnd: subscriptionRow.periodEnd?.toISOString() ?? null,
          stripeSubscriptionId: subscriptionRow.stripeSubscriptionId,
          invoiceAmountUsd: base.invoiceAmountUsd,
        }
      : null,
  }
}

export async function renameDashboardOrganization(
  organizationId: string,
  name: string,
  actor: AdminMutationActor
) {
  const normalizedName = name.trim()
  if (!normalizedName || normalizedName.length > 120) {
    throw new Error('Organization name must be between 1 and 120 characters')
  }
  const previousName = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [row] = await tx
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
      .limit(1)
    if (!row) throw new Error('Organization not found')
    if (row.name !== normalizedName) {
      await tx
        .update(organization)
        .set({ name: normalizedName, updatedAt: new Date() })
        .where(eq(organization.id, organizationId))
    }
    return row.name
  })

  if (previousName !== normalizedName) {
    recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: AuditAction.ORGANIZATION_UPDATED,
      resourceType: AuditResourceType.ORGANIZATION,
      resourceId: organizationId,
      resourceName: normalizedName,
      description: `Admin renamed organization from ${previousName} to ${normalizedName}`,
      metadata: { previousName, name: normalizedName },
    })
  }
}

export async function updateDashboardEnterpriseSeats(
  organizationId: string,
  seats: number,
  actor: AdminMutationActor
) {
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [subscriptionRow] = await tx
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          eq(subscription.plan, 'enterprise'),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
      .for('update')
      .limit(1)
    if (!subscriptionRow) throw new Error('Active Enterprise subscription not found')
    const [memberCountRow] = await tx
      .select({ value: count() })
      .from(member)
      .where(eq(member.organizationId, organizationId))
    const pendingSeats = await countPendingSeatInvitations(organizationId, tx)
    const requiredSeats = (memberCountRow?.value ?? 0) + pendingSeats
    // A self-serve contract's seats are its committed baseline; members past it are trued up.
    if (seats < requiredSeats && !isEnterpriseSelfServe(subscriptionRow)) {
      throw new Error(
        `Seat capacity cannot be below ${requiredSeats} occupied or reserved seats (${memberCountRow?.value ?? 0} members and ${pendingSeats} pending invitations)`
      )
    }
    // A pilot's seat cap is its sponsorship's, recorded here under the lock; the metadata intent
    // carries the change to Stripe for the contract terms the webhook reads.
    await recordSponsorshipSeatsTx(tx, subscriptionRow.id, seats)
    await enqueueEnterpriseMetadataIntent(tx, {
      subscriptionId: subscriptionRow.id,
      appliedMetadata: subscriptionRow.metadata,
      buildDesiredMetadata: (current) => ({ ...current, seats }),
    })
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORG_SEAT_PROVISIONED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: `Admin requested Enterprise seat capacity ${seats}`,
    metadata: { seats },
  })
}

interface DashboardEnterpriseReportingPeriod {
  reportingPeriodInterval: 'month' | 'year'
  reportingPeriodAnchorDate: string
}

function validateDashboardEnterpriseReportingPeriod(values: DashboardEnterpriseReportingPeriod) {
  const reportingPeriod = resolveEnterpriseReportingPeriod(
    values.reportingPeriodAnchorDate,
    values.reportingPeriodInterval
  )
  if (!reportingPeriod) {
    throw new Error('Reporting-period anchor must be a valid UTC date that is not in the future')
  }
  return reportingPeriod
}

export async function previewDashboardEnterpriseReportingPeriod(
  organizationId: string,
  values: DashboardEnterpriseReportingPeriod
) {
  const reportingPeriod = validateDashboardEnterpriseReportingPeriod(values)
  const [[org], [subscriptionRow]] = await Promise.all([
    db
      .select({ orgUsageLimit: organization.orgUsageLimit })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .limit(1),
    db
      .select({ id: subscription.id })
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          eq(subscription.plan, 'enterprise'),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
      .limit(1),
  ])
  if (!org || !subscriptionRow) throw new Error('Active Enterprise subscription not found')
  const spend = await readDashboardLedgerSpend([
    organizationWindow(organizationId, reportingPeriod),
  ])
  const usedDollars = spend.get(organizationId) ?? 0
  const limitDollars = Number(org.orgUsageLimit ?? 0)
  return {
    reportingPeriod: {
      anchorDate: reportingPeriod.anchorDate,
      interval: reportingPeriod.interval,
      currentStart: reportingPeriod.start.toISOString(),
      currentEnd: reportingPeriod.end.toISOString(),
      source: reportingPeriod.source,
    },
    usage: {
      usedDollars,
      limitDollars,
      usedCredits: dollarsToCredits(usedDollars),
      limitCredits: dollarsToCredits(limitDollars),
      workflowRuns: null,
    },
    exceedsLimit: usedDollars > limitDollars,
  }
}

export async function updateDashboardEnterpriseReportingPeriod(
  organizationId: string,
  values: DashboardEnterpriseReportingPeriod,
  actor: AdminMutationActor
) {
  validateDashboardEnterpriseReportingPeriod(values)
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [subscriptionRow] = await tx
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          eq(subscription.plan, 'enterprise'),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
      .for('update')
      .limit(1)
    if (!subscriptionRow?.stripeSubscriptionId) {
      throw new Error('Active Stripe-backed Enterprise subscription not found')
    }
    if (isEnterpriseSelfServe(subscriptionRow)) {
      throw new Error(
        'Self-serve contracts measure usage on Stripe billing periods. Turn off self-serve to set a reporting period.'
      )
    }
    await enqueueEnterpriseMetadataIntent(tx, {
      subscriptionId: subscriptionRow.id,
      appliedMetadata: subscriptionRow.metadata,
      buildDesiredMetadata: (current) => ({
        ...current,
        reportingPeriodAnchorDate: values.reportingPeriodAnchorDate,
        reportingPeriodInterval: values.reportingPeriodInterval,
      }),
    })
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin requested Enterprise reporting-period update',
    metadata: { ...values },
  })
}

export async function retryDashboardEnterpriseConfigurationUpdate(
  organizationId: string,
  operationId: string,
  actor: AdminMutationActor
) {
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [subscriptionRow] = await tx
      .select({ id: subscription.id })
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          eq(subscription.plan, 'enterprise'),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
      .for('update')
      .limit(1)
    if (!subscriptionRow) throw new Error('Active Enterprise subscription not found')
    const [event] = await tx
      .select({ status: outboxEvent.status, payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.id, operationId),
          eq(outboxEvent.eventType, ENTERPRISE_METADATA_SYNC_EVENT_TYPE)
        )
      )
      .for('update')
      .limit(1)
    const payload = enterpriseMetadataSyncPayloadSchema.safeParse(event?.payload)
    if (!event || !payload.success || payload.data.subscriptionId !== subscriptionRow.id) {
      throw new Error('Enterprise configuration update not found')
    }
    if (event.status !== 'dead_letter') {
      throw new Error('Only a failed Enterprise configuration update can be retried')
    }
    if (payload.data.terms) {
      throw new Error(
        'Legacy Enterprise commercial-term updates cannot be retried. Submit a new reporting-period change instead.'
      )
    }
    await tx
      .update(outboxEvent)
      .set({
        status: 'pending',
        attempts: 0,
        lastError: null,
        availableAt: new Date(),
        lockedAt: null,
        processedAt: null,
        payload: sql`((${outboxEvent.payload}::jsonb - 'acknowledgement') || ${JSON.stringify({ deliveryRevision: payload.data.deliveryRevision + 1 })}::jsonb)::json`,
      })
      .where(eq(outboxEvent.id, operationId))
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin retried Enterprise configuration update',
    metadata: { operationId },
  })
}

/** A personal organization bills its owner's own plan, so it carries no organization balance or limits. */
const PERSONAL_ORGANIZATION_BILLING_REFUSAL =
  "Personal organizations bill their owner's own plan: change the user's balance or limits instead."
/**
 * Turns an Enterprise contract's self-serve billing on or off. Enabling clears the reporting-period
 * anchor (self-serve overage closes on Stripe billing periods), so a contract whose reporting
 * interval differs must restate included usage for the billing interval. Disabling restores the
 * hard caps and emailed invoices.
 */
export async function updateDashboardEnterpriseSelfServe(
  organizationId: string,
  values: { enabled: boolean; seatPriceUsd?: number; usageLimitDollars?: number },
  actor: AdminMutationActor
) {
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [org] = await tx
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
      .limit(1)
    if (!org) throw new Error('Organization not found')
    const [subscriptionRow] = await tx
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, organizationId),
          eq(subscription.plan, 'enterprise'),
          inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
        )
      )
      .for('update')
      .limit(1)
    if (!subscriptionRow) throw new Error('Active Enterprise subscription not found')
    // Self-serve bills seats and usage past the contract; a sponsorship bills nothing, so turning
    // it on would hand out unbilled seats and usage.
    if (
      values.enabled &&
      !(await getOrganizationBillingPolicy(tx, organizationId)).policy.changes.adminSelfServe
    ) {
      throw new Error('Sponsored pilots cannot use self-serve')
    }

    if (!values.enabled) {
      // Off restores the hard seat cap, which the contract webhook refuses below occupied seats.
      const [memberCountRow] = await tx
        .select({ value: count() })
        .from(member)
        .where(eq(member.organizationId, organizationId))
      const requiredSeats =
        (memberCountRow?.value ?? 0) + (await countPendingSeatInvitations(organizationId, tx))
      const contractSeats = metadataNumber(toRecord(subscriptionRow.metadata), 'seats') ?? 0
      if (contractSeats < requiredSeats) {
        throw new Error(
          `Raise contracted seats to at least ${requiredSeats} occupied or reserved seats before turning off self-serve`
        )
      }
    }

    const prepaidBalanceDollars = Number(org.creditBalance ?? 0)
    if (
      values.usageLimitDollars !== undefined &&
      values.usageLimitDollars < prepaidBalanceDollars
    ) {
      throw new Error('Enterprise usage limit cannot be below its prepaid balance')
    }
    await enqueueEnterpriseMetadataIntent(tx, {
      subscriptionId: subscriptionRow.id,
      appliedMetadata: subscriptionRow.metadata,
      buildDesiredMetadata: (current) => {
        if (!values.enabled) return { ...current, selfServe: null }
        if (values.seatPriceUsd === undefined) {
          throw new Error('A seat price is required to enable self-serve')
        }
        const reportingInterval = current.reportingPeriodInterval
        if (
          values.usageLimitDollars === undefined &&
          typeof current.reportingPeriodAnchorDate === 'string' &&
          reportingInterval !== undefined &&
          reportingInterval !== subscriptionRow.billingInterval
        ) {
          throw new Error(
            `Usage is reported each ${String(reportingInterval)} but billed each ${String(subscriptionRow.billingInterval)}. Restate the included usage per billing period to enable self-serve.`
          )
        }
        const usageLimitCredits =
          values.usageLimitDollars === undefined
            ? configuredEnterpriseUsageLimitCredits(current)
            : dollarsToCredits(values.usageLimitDollars - prepaidBalanceDollars)
        return {
          ...current,
          selfServe: 'true',
          seatPriceCents: Math.round(values.seatPriceUsd * 100),
          usageLimitCredits,
          reportingPeriodAnchorDate: null,
          reportingPeriodInterval: null,
        }
      },
    })
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: values.enabled
      ? 'Admin requested Enterprise self-serve billing'
      : 'Admin requested Enterprise self-serve billing off',
    metadata: values,
  })
}

/**
 * Returns a self-serve Enterprise contract from automatic payment to emailed invoices due in 30
 * days. Only invoices created afterwards change; the saved payment method stays on file.
 */
export async function revertDashboardEnterpriseToInvoicing(
  organizationId: string,
  actor: AdminMutationActor
) {
  const [subscriptionRow] = await db
    .select({ stripeSubscriptionId: subscription.stripeSubscriptionId })
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        eq(subscription.plan, 'enterprise'),
        inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES)
      )
    )
    .limit(1)
  if (!subscriptionRow?.stripeSubscriptionId) {
    throw new Error('Active Enterprise subscription not found')
  }
  await requireStripeClient().subscriptions.update(subscriptionRow.stripeSubscriptionId, {
    collection_method: 'send_invoice',
    days_until_due: INVOICE_DAYS_UNTIL_DUE,
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin returned Enterprise contract to invoice payment',
  })
}

export async function updateDashboardOrganizationLimits(
  organizationId: string,
  values: {
    usageLimitDollars?: number
    concurrencyLimit?: number | null
    workflowExecutionTimeoutSeconds?: number | null
  },
  actor: AdminMutationActor
) {
  const providerBacked = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [org] = await tx
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
      .limit(1)
    if (!org) throw new Error('Organization not found')
    if (org.kind === 'personal') {
      throw new OrchestrationError('conflict', PERSONAL_ORGANIZATION_BILLING_REFUSAL)
    }
    const [subscriptionRow] = await tx
      .select()
      .from(subscription)
      .where(eq(subscription.referenceId, organizationId))
      .orderBy(
        sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
        sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
        desc(subscription.id)
      )
      .for('update')
      .limit(1)
    const metadata = toRecord(subscriptionRow?.metadata)
    if (values.concurrencyLimit !== undefined && subscriptionRow?.plan !== 'enterprise') {
      throw new Error('Concurrency is editable only for Enterprise organizations')
    }
    if (
      values.workflowExecutionTimeoutSeconds !== undefined &&
      subscriptionRow?.plan !== 'enterprise'
    ) {
      throw new Error('Workflow execution timeout is editable only for Enterprise organizations')
    }

    if (subscriptionRow?.plan === 'enterprise') {
      if (!hasPaidSubscriptionStatus(subscriptionRow.status)) {
        throw new Error('Enterprise limits can be changed only for an active subscription')
      }
      // A sponsored pilot's prepaid balance is frozen, so it neither raises nor floors the limit.
      const { policy } = await getOrganizationBillingPolicy(tx, organizationId)
      const prepaidBalanceDollars = policy.creditCountsTowardLimit
        ? Number(org.creditBalance ?? 0)
        : 0
      if (
        values.usageLimitDollars !== undefined &&
        values.usageLimitDollars < prepaidBalanceDollars
      ) {
        throw new Error('Enterprise usage limit cannot be below its prepaid balance')
      }
      await enqueueEnterpriseMetadataIntent(tx, {
        subscriptionId: subscriptionRow.id,
        appliedMetadata: subscriptionRow.metadata,
        buildDesiredMetadata: (current) => {
          const configuredUsageLimit =
            values.usageLimitDollars === undefined
              ? configuredEnterpriseUsageLimitCredits(current)
              : dollarsToCredits(values.usageLimitDollars - prepaidBalanceDollars)
          return {
            ...current,
            usageLimitCredits: configuredUsageLimit,
            ...(values.concurrencyLimit !== undefined
              ? { concurrencyLimit: values.concurrencyLimit }
              : {}),
            ...(values.workflowExecutionTimeoutSeconds !== undefined
              ? { workflowExecutionTimeoutSeconds: values.workflowExecutionTimeoutSeconds }
              : {}),
          }
        },
      })
      return true
    }

    const [memberCountRow] = await tx
      .select({ value: count() })
      .from(member)
      .where(eq(member.organizationId, organizationId))
    const teamEconomics = getTeamOrganizationEconomics(subscriptionRow, memberCountRow?.value ?? 0)
    const planAllowance = teamEconomics?.planAllowanceDollars ?? 0
    if (!(await getOrganizationBillingPolicy(tx, organizationId)).policy.adminLimitEditable) {
      throw new Error(SPONSORED_TEAM_LIMIT_EDIT_REFUSAL)
    }
    const prepaid = Number(org.creditBalance)
    const configuredUsageLimit =
      values.usageLimitDollars ??
      (metadataNumber(metadata, 'usageLimitCredits') === null
        ? Number(org.orgUsageLimit ?? 0)
        : creditsToDollars(metadataNumber(metadata, 'usageLimitCredits') ?? 0))
    const effective = Math.max(configuredUsageLimit, planAllowance + prepaid)
    await tx
      .update(organization)
      .set({ orgUsageLimit: effective.toString(), updatedAt: new Date() })
      .where(eq(organization.id, organizationId))
    if (subscriptionRow) {
      await tx
        .update(subscription)
        .set({
          metadata: {
            ...metadata,
            usageLimitCredits: dollarsToCredits(configuredUsageLimit),
          },
        })
        .where(eq(subscription.id, subscriptionRow.id))
    }
    return false
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORGANIZATION_UPDATED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: providerBacked
      ? 'Admin requested Enterprise organization-limit update'
      : 'Admin updated organization limits',
    metadata: values,
  })
}

/** Measurements a grant takes before holding a sponsored Team's credit for the next sync. */
const GRANT_MEASURE_ATTEMPTS = 3

/** A sponsored Team's period rolled between a grant's measurement and its transaction. */
class SponsoredGrantUnmeasuredError extends Error {
  constructor() {
    super('The sponsored Team period rolled while the grant measured it')
    this.name = 'SponsoredGrantUnmeasuredError'
  }
}

export async function grantDashboardOrganizationBalance(
  organizationId: string,
  amountDollars: number,
  reason: string | undefined,
  operationId: string,
  actor: AdminMutationActor
) {
  const normalizedReason = reason?.trim() || null
  const grant = (
    sponsoredTeamOwed: Awaited<ReturnType<typeof measureSponsoredTeamOwed>>,
    holdIfUnmeasured: boolean
  ) =>
    db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      return executeTransactionallyIdempotent(tx, {
        namespace: 'admin-credit-grant',
        operationId,
        requestFingerprint: JSON.stringify({
          organizationId,
          amountDollars,
          reason: normalizedReason,
        }),
        operation: async () => {
          const [org] = await tx
            .select()
            .from(organization)
            .where(eq(organization.id, organizationId))
            .for('update')
            .limit(1)
          if (!org) throw new Error('Organization not found')
          if (org.kind === 'personal') {
            throw new OrchestrationError('conflict', PERSONAL_ORGANIZATION_BILLING_REFUSAL)
          }
          const [subscriptionRow] = await tx
            .select({
              plan: subscription.plan,
              metadata: subscription.metadata,
              billingInterval: subscription.billingInterval,
              periodStart: subscription.periodStart,
              allowancePeriodStart: subscription.allowancePeriodStart,
              allowanceSeatMonths: subscription.allowanceSeatMonths,
            })
            .from(subscription)
            .where(eq(subscription.referenceId, organizationId))
            .orderBy(
              sql`case when ${subscription.status} in ('active', 'past_due') then 0 else 1 end`,
              sql`coalesce(${subscription.endedAt}, ${subscription.canceledAt}, ${subscription.periodEnd}, ${subscription.periodStart}) desc nulls last`,
              desc(subscription.id)
            )
            .limit(1)
          const [memberCountRow] = await tx
            .select({ value: count() })
            .from(member)
            .where(eq(member.organizationId, organizationId))
          const teamEconomics = getTeamOrganizationEconomics(
            subscriptionRow,
            memberCountRow?.value ?? 0
          )
          const planAllowanceDollars = teamEconomics?.planAllowanceDollars ?? 0
          const subscriptionMetadata = toRecord(subscriptionRow?.metadata)
          const configuredUsageLimitCredits = metadataNumber(
            subscriptionMetadata,
            'usageLimitCredits'
          )
          const configuredUsageLimitDollars =
            configuredUsageLimitCredits === null
              ? null
              : creditsToDollars(configuredUsageLimitCredits)
          const grantDollarDelta = toDecimal(amountDollars).toString()
          // A sponsored Enterprise pilot's credit waits for a paid contract, so its grant does not
          // raise the admin-set limit; a sponsored Team's grant raises it like any paid Team's.
          const creditWaits = !(await getOrganizationBillingPolicy(tx, organizationId)).policy
            .creditCountsTowardLimit
          const usageLimitFallback = getOrganizationUsageLimitFallbackDollars({
            creditBalanceDollarsBeforeGrant: org.creditBalance,
            planAllowanceDollars,
            configuredUsageLimitDollars,
          })
          // A sponsored Team's grant, its pending period's settlement and its limit change together;
          // other plans add the grant here, and paid ones keep any higher limit and add it on top.
          const sponsoredTeam = creditWaits
            ? 'not-governing'
            : await addSponsoredTeamCreditTx(tx, organizationId, amountDollars, sponsoredTeamOwed, {
                holdIfUnmeasured,
              })
          // The period rolled after it was measured: roll back and measure again.
          if (sponsoredTeam === 'unmeasured') throw new SponsoredGrantUnmeasuredError()
          if (sponsoredTeam === 'not-governing') {
            await tx
              .update(organization)
              .set({
                creditBalance: sql`${organization.creditBalance} + ${grantDollarDelta}::numeric`,
                updatedAt: new Date(),
              })
              .where(eq(organization.id, organizationId))
          }
          if (!creditWaits && sponsoredTeam === 'not-governing') {
            await tx
              .update(organization)
              .set({
                orgUsageLimit: sql`greatest(coalesce(${organization.orgUsageLimit}, 0), ${usageLimitFallback}::numeric) + ${grantDollarDelta}::numeric`,
              })
              .where(eq(organization.id, organizationId))
          }
          const [updated] = await tx
            .select({
              creditBalance: organization.creditBalance,
              orgUsageLimit: organization.orgUsageLimit,
            })
            .from(organization)
            .where(eq(organization.id, organizationId))
          if (!updated || updated.orgUsageLimit === null) {
            throw new Error('Organization disappeared during credit grant')
          }
          return {
            prepaidBalanceDollars: Number(updated.creditBalance),
            usageLimitDollars: Number(updated.orgUsageLimit),
          }
        },
      })
    })
  let outcome: Awaited<ReturnType<typeof grant>> | null = null
  for (let attempt = 1; !outcome; attempt++) {
    // Read before the locks: it sums the ledger, and the grant checks the period it measured.
    const sponsoredTeamOwed = await measureSponsoredTeamOwed(organizationId)
    try {
      outcome = await grant(sponsoredTeamOwed, attempt >= GRANT_MEASURE_ATTEMPTS)
    } catch (error) {
      if (!(error instanceof SponsoredGrantUnmeasuredError)) throw error
    }
  }
  const granted = outcome.result
  if (outcome.isFirstTime) {
    recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: AuditAction.CREDIT_ISSUED,
      resourceType: AuditResourceType.BILLING,
      resourceId: organizationId,
      description: `Admin granted $${amountDollars} in prepaid balance to organization`,
      metadata: { amountDollars, reason: normalizedReason, operationId },
    })
  }
  return granted
}

export async function grantDashboardUserBalance(
  userId: string,
  amountDollars: number,
  reason: string | undefined,
  operationId: string,
  actor: AdminMutationActor
) {
  const normalizedReason = reason?.trim() || null
  /**
   * Decides the eligibility of a stats row this grant may have to create, with
   * the same email check as every other row creation. Looked up before the
   * transaction so it never holds a second pooled connection inside it.
   */
  const freeTierEligibleIfCreated = !(await identityHadFreeAllowance(userId, {
    includeSignIns: false,
  }))
  const outcome = await db.transaction(async (tx) => {
    await acquireUserBillingIdentityLock(tx, userId)
    const [account] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    if (!account) throw new Error('User not found')

    const initialSubscription = await getHighestPrioritySubscription(userId, {
      executor: tx,
      onError: 'throw',
    })
    const [initialMembership] = await tx
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(1)
    const initialUsageLimit =
      initialMembership || isOrgScopedSubscription(initialSubscription, userId)
        ? null
        : getPerUserMinimumLimit(initialSubscription, freeTierEligibleIfCreated).toString()
    await tx
      .insert(userStats)
      .values({
        id: generateId(),
        userId,
        currentUsageLimit: initialUsageLimit,
        freeTierEligible: freeTierEligibleIfCreated,
        usageLimitUpdatedAt: new Date(),
      })
      .onConflictDoNothing({ target: userStats.userId })

    const [stats] = await tx
      .select({
        creditBalance: userStats.creditBalance,
        currentUsageLimit: userStats.currentUsageLimit,
        freeTierEligible: userStats.freeTierEligible,
      })
      .from(userStats)
      .where(eq(userStats.userId, userId))
      .for('update')
      .limit(1)
    if (!stats) throw new Error('User usage record not found')

    return executeTransactionallyIdempotent(tx, {
      namespace: 'admin-credit-grant',
      operationId,
      requestFingerprint: JSON.stringify({ userId, amountDollars, reason: normalizedReason }),
      operation: async () => {
        const [currentMembership] = await tx
          .select({ organizationId: member.organizationId })
          .from(member)
          .where(eq(member.userId, userId))
          .limit(1)
        if (currentMembership) {
          throw new Error(
            `User belongs to organization ${currentMembership.organizationId}; grant prepaid balance from Organizations instead`
          )
        }
        const billingSubscription = await getHighestPrioritySubscription(userId, {
          executor: tx,
          onError: 'throw',
        })
        if (isOrgScopedSubscription(billingSubscription, userId)) {
          throw new Error(
            'User is billed through an organization; grant prepaid balance from Organizations instead'
          )
        }

        const grantDollarDelta = toDecimal(amountDollars).toString()
        const usageLimitFallback = toDecimal(
          getPerUserMinimumLimit(billingSubscription, stats.freeTierEligible)
        )
          .plus(toDecimal(stats.creditBalance))
          .toString()
        const nextUsageLimit =
          billingSubscription && hasPaidSubscriptionStatus(billingSubscription.status)
            ? sql`greatest(coalesce(${userStats.currentUsageLimit}, 0), ${usageLimitFallback}::numeric) + ${grantDollarDelta}::numeric`
            : sql`${usageLimitFallback}::numeric + ${grantDollarDelta}::numeric`
        const [updated] = await tx
          .update(userStats)
          .set({
            creditBalance: sql`${userStats.creditBalance} + ${grantDollarDelta}::numeric`,
            currentUsageLimit: nextUsageLimit,
            usageLimitUpdatedAt: new Date(),
          })
          .where(eq(userStats.userId, userId))
          .returning({
            creditBalance: userStats.creditBalance,
            currentUsageLimit: userStats.currentUsageLimit,
          })
        if (!updated || updated.currentUsageLimit === null) {
          throw new Error('User disappeared during credit grant')
        }
        return {
          prepaidBalanceDollars: Number(updated.creditBalance),
          usageLimitDollars: Number(updated.currentUsageLimit),
        }
      },
    })
  })

  if (outcome.isFirstTime) {
    recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: AuditAction.CREDIT_ISSUED,
      resourceType: AuditResourceType.BILLING,
      resourceId: userId,
      description: `Admin granted $${amountDollars} in prepaid balance to user`,
      metadata: { amountDollars, reason: normalizedReason, operationId },
    })
  }
  return outcome.result
}

export async function getDashboardMemberTransferPreflight(
  destinationOrganizationId: string,
  userId: string,
  workspacePage: PaginationInput = { search: '', limit: 50, offset: 0 }
) {
  const search = workspacePage.search.trim()
  const limit = Math.min(Math.max(workspacePage.limit, 1), 250)
  const offset = Math.max(workspacePage.offset, 0)
  const allPersonalWorkspacesWhere = await joinAttachableWorkspacesWhere(db, userId)
  const matchingPersonalWorkspacesWhere = and(
    allPersonalWorkspacesWhere,
    search ? or(eq(workspace.id, search), ilike(workspace.name, `%${search}%`)) : undefined
  )
  const [[destination], [target], personalWorkspaceCount, personalWorkspaces, selectionRows] =
    await Promise.all([
      db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, destinationOrganizationId))
        .limit(1),
      db
        .select({
          id: user.id,
          name: user.name,
          email: user.email,
          memberId: member.id,
          role: member.role,
          organizationId: member.organizationId,
          organizationName: organization.name,
          organizationKind: organization.kind,
        })
        .from(user)
        .leftJoin(member, eq(member.userId, user.id))
        .leftJoin(organization, eq(organization.id, member.organizationId))
        .where(eq(user.id, userId))
        .limit(1),
      db.select({ value: count() }).from(workspace).where(matchingPersonalWorkspacesWhere),
      db
        .select({ id: workspace.id, name: workspace.name, archivedAt: workspace.archivedAt })
        .from(workspace)
        .where(matchingPersonalWorkspacesWhere)
        .orderBy(workspace.name, workspace.id)
        .limit(limit)
        .offset(offset),
      db
        .select({
          id: workspace.id,
          name: workspace.name,
          archivedAt: workspace.archivedAt,
          total: sql<number>`count(*) over()`.mapWith(Number),
        })
        .from(workspace)
        .where(allPersonalWorkspacesWhere)
        .orderBy(workspace.id)
        .limit(MAX_ADMIN_MEMBER_WORKSPACE_SELECTION + 1),
    ])
  if (!destination) throw new Error('Destination organization not found')
  if (!target) throw new Error('User not found')

  /**
   * A personal organization is no team membership: the add retires it, and its owner role and
   * connections are not a source organization's to transfer.
   */
  const teamOrganizationId =
    target.organizationKind === 'team' ? (target.organizationId ?? null) : null
  const credentialDependencies = teamOrganizationId
    ? await getOrganizationTransferCredentialDependencies(userId, teamOrganizationId)
    : []
  const alreadyInDestination = target.organizationId === destinationOrganizationId
  const reason = alreadyInDestination
    ? 'User is already a member of this organization'
    : teamOrganizationId && target.role === 'owner'
      ? 'Transfer organization ownership before moving this user'
      : credentialDependencies.length > 0
        ? 'Reconnect or remove source-organization credentials owned by this user before transfer'
        : null
  const matchingWorkspaceTotal = personalWorkspaceCount[0]?.value ?? 0
  const totalEligibleWorkspaces = selectionRows[0]?.total ?? 0
  const includesAllEligible = totalEligibleWorkspaces <= MAX_ADMIN_MEMBER_WORKSPACE_SELECTION

  return {
    user: { id: target.id, name: target.name, email: target.email },
    currentOrganization:
      teamOrganizationId && target.organizationName && target.role
        ? { id: teamOrganizationId, name: target.organizationName, role: target.role }
        : null,
    personalWorkspaces: personalWorkspaces.map((row) => ({
      id: row.id,
      name: row.name,
      archived: row.archivedAt !== null,
    })),
    workspacePagination: {
      total: matchingWorkspaceTotal,
      limit,
      offset,
      hasMore: offset + personalWorkspaces.length < matchingWorkspaceTotal,
    },
    workspaceSelection: {
      totalEligible: totalEligibleWorkspaces,
      defaultSelectedIds: includesAllEligible ? selectionRows.map((row) => row.id) : [],
      defaultSelectedWorkspaces: includesAllEligible
        ? selectionRows.map(({ total: _total, archivedAt, ...row }) => ({
            ...row,
            archived: archivedAt !== null,
          }))
        : [],
      includesAllEligible,
      limit: MAX_ADMIN_MEMBER_WORKSPACE_SELECTION,
    },
    credentialDependencies,
    canAdd: reason === null,
    reason,
  }
}

export async function updateDashboardOrganizationMember(
  organizationId: string,
  memberId: string,
  values: { role?: 'admin' | 'member'; usageLimitDollars?: number | null },
  actor: AdminMutationActor
) {
  const existing = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    const [memberRow] = await tx
      .select()
      .from(member)
      .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
      .for('update')
      .limit(1)
    if (!memberRow) throw new Error('Member not found')
    if (memberRow.role === 'owner' && values.role) {
      throw new Error('Use ownership transfer for owners')
    }
    if (values.role) {
      await tx.update(member).set({ role: values.role }).where(eq(member.id, memberId))
    }
    if (values.usageLimitDollars !== undefined) {
      await setOrgMemberUsageLimit(
        organizationId,
        memberRow.userId,
        values.usageLimitDollars,
        actor.id ?? undefined,
        tx
      )
    }
    return memberRow
  })
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin updated organization member',
    metadata: { targetUserId: existing.userId, memberId, ...values },
  })
}

export async function removeDashboardOrganizationMember(
  organizationId: string,
  memberId: string,
  actor: AdminMutationActor
) {
  const [existing] = await db
    .select()
    .from(member)
    .where(and(eq(member.id, memberId), eq(member.organizationId, organizationId)))
    .limit(1)
  if (!existing) throw new Error('Member not found')
  const result = await removeUserFromOrganization({
    userId: existing.userId,
    organizationId,
    memberId,
    actor: actor.id ? { type: 'user', userId: actor.id } : { type: 'system', name: actor.name },
  })
  deliverRunStops(result.stoppedRuns)
  if (!result.success) throw new Error(result.error ?? 'Failed to remove member')
  try {
    await reconcileOrganizationSeats({
      organizationId,
      reason: 'admin-member-removed',
      actorId: actor.id ?? undefined,
    })
  } catch {
    // See add path: reconciliation is retry-safe and must not turn a committed
    // membership mutation into an API failure.
  }
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORG_MEMBER_REMOVED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin removed organization member',
    metadata: { targetUserId: existing.userId, memberId },
  })
}

export async function transferDashboardOrganizationOwnership(
  organizationId: string,
  newOwnerUserId: string,
  actor: AdminMutationActor
) {
  const [currentOwner] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
    .limit(1)
  if (!currentOwner) throw new Error('Organization owner not found')
  const [target] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, newOwnerUserId)))
    .limit(1)
  if (!target) throw new Error('New owner must already be an internal member')
  const result = await transferOrganizationOwnership({
    organizationId,
    currentOwnerUserId: currentOwner.userId,
    newOwnerUserId,
  })
  if (!result.success) throw new Error(result.error ?? 'Ownership transfer failed')
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.ORG_MEMBER_ROLE_CHANGED,
    resourceType: AuditResourceType.ORGANIZATION,
    resourceId: organizationId,
    description: 'Admin transferred organization ownership',
    metadata: { previousOwnerUserId: currentOwner.userId, newOwnerUserId },
  })
}
