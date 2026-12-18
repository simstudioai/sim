import { db } from '@sim/db'
import {
  member,
  organization,
  organizationMemberUsageLimit,
  permissions,
  usageLog,
  workspace,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import {
  type AnyColumn,
  and,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  notExists,
  or,
  type SQLWrapper,
  sql,
} from 'drizzle-orm'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { budgetAppliesTo } from '@/lib/billing/core/budget-rule'
import { readLedgerBounded } from '@/lib/billing/core/ledger-read'
import { resolveSubscriptionUsagePeriod } from '@/lib/billing/core/reporting-period'
import { readSoftMemberUsage } from '@/lib/billing/core/reporting-usage-cache'
import type { UsageQueryPeriod } from '@/lib/billing/core/usage-log'
import { Decimal, toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('OrgMemberLimits')

/** A `member` row of `userId` (an ID, or a column of an outer query) in the organization. */
function isMemberOf(organizationId: string, userId: string | SQLWrapper) {
  return and(eq(member.organizationId, organizationId), eq(member.userId, userId))
}

/** A workspace grant of `userId` in the organization, with `workspace` joined; archived ones count. */
function hasWorkspaceAccessIn(organizationId: string, userId: string | SQLWrapper) {
  return and(
    eq(permissions.userId, userId),
    eq(permissions.entityType, 'workspace'),
    eq(workspace.organizationId, organizationId)
  )
}

/**
 * Includes external collaborators whose explicit workspace access belongs to the organization.
 * Retained grants on archived workspaces still qualify so their caps remain manageable.
 * Mutations hold the organization fence before requesting a shared relationship lock;
 * together these stabilize workspace scope and access through the write.
 */
export async function isOrgMemberUsageLimitTarget(
  organizationId: string,
  userId: string,
  options: { executor?: DbOrTx; forShare?: boolean } = {}
): Promise<boolean> {
  const executor = options.executor ?? db
  const memberQuery = executor
    .select({ id: member.id })
    .from(member)
    .where(isMemberOf(organizationId, userId))
    .limit(1)
  const [organizationMember] = options.forShare ? await memberQuery.for('share') : await memberQuery
  if (organizationMember) return true

  const workspaceQuery = executor
    .select({ id: permissions.id })
    .from(permissions)
    .innerJoin(workspace, eq(workspace.id, permissions.entityId))
    .where(hasWorkspaceAccessIn(organizationId, userId))
    .limit(1)
  const [workspaceMember] = options.forShare
    ? await workspaceQuery.for('share', { of: permissions })
    : await workspaceQuery
  return Boolean(workspaceMember)
}

/** Where a member's effective cap comes from; `none` when neither applies to them. */
type OrgMemberUsageLimitSource = 'member' | 'organization_default' | 'none'

export interface OrgMemberUsageLimit {
  /** Effective cap in dollars, or null when no per-member cap applies. */
  limit: number | null
  source: OrgMemberUsageLimitSource
  /** The member's own cap in dollars; null without one, or for a no-cap override row. */
  memberLimit: number | null
  /** The organization default in dollars, or null when it sets none. Never applies to the owner. */
  defaultLimit: number | null
  isOrganizationOwner: boolean
}

/** Whether the person owns the organization, as a column to select. */
export function isOrganizationOwner(organizationId: string, userId: string | AnyColumn) {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${member}
    WHERE ${member.organizationId} = ${organizationId}
      AND ${member.userId} = ${userId}
      AND ${member.role} = 'owner'
  )`
}

/** A dollar amount as a number, or null when unset. */
export function readDollars(value: string | number | null): number | null {
  return value === null ? null : toNumber(toDecimal(value))
}

/**
 * Resolve a member's effective per-organization usage cap (dollars). The member's own row
 * wins, a row with a null limit being the explicit no-cap override; without a row the
 * organization default applies ({@link resolveOrgMemberUsageLimit}). Independent of
 * `user_stats.current_usage_limit` (the user's personal subscription cap), so it covers
 * external members without clobbering their personal limit.
 *
 * With `forUpdate`, the read holds what it decided from until commit: the organization row
 * FOR SHARE (conflicting with a default change, which takes it FOR NO KEY UPDATE), then the
 * member's cap row FOR UPDATE. Postgres cannot lock the outer side of a join, so that read
 * takes two queries. Ownership changes take the organization mutation lock, which the caller holds.
 */
export async function getOrgMemberUsageLimit(
  organizationId: string,
  userId: string,
  executor: DbOrTx = db,
  options: { forUpdate?: boolean } = {}
): Promise<OrgMemberUsageLimit> {
  if (!options.forUpdate) {
    const [row] = await executor
      .select({
        defaultLimit: organization.defaultMemberUsageLimit,
        memberRowId: organizationMemberUsageLimit.id,
        memberLimit: organizationMemberUsageLimit.usageLimit,
        isOwner: isOrganizationOwner(organizationId, userId),
      })
      .from(organization)
      .leftJoin(
        organizationMemberUsageLimit,
        and(
          eq(organizationMemberUsageLimit.organizationId, organization.id),
          eq(organizationMemberUsageLimit.userId, userId)
        )
      )
      .where(eq(organization.id, organizationId))
      .limit(1)
    return resolveOrgMemberUsageLimit({
      defaultLimit: row?.defaultLimit ?? null,
      memberRow: row?.memberRowId ? { usageLimit: row.memberLimit } : undefined,
      isOwner: row?.isOwner ?? false,
    })
  }
  const [org] = await executor
    .select({
      defaultLimit: organization.defaultMemberUsageLimit,
      isOwner: isOrganizationOwner(organizationId, userId),
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('share')
    .limit(1)
  const [memberRow] = await executor
    .select({ usageLimit: organizationMemberUsageLimit.usageLimit })
    .from(organizationMemberUsageLimit)
    .where(
      and(
        eq(organizationMemberUsageLimit.organizationId, organizationId),
        eq(organizationMemberUsageLimit.userId, userId)
      )
    )
    .for('update')
    .limit(1)
  return resolveOrgMemberUsageLimit({
    defaultLimit: org?.defaultLimit ?? null,
    memberRow,
    isOwner: org?.isOwner ?? false,
  })
}

/**
 * The one place the member-cap rules live: the member's own row wins, a null limit on it being
 * the explicit no-cap override; without a row the organization default applies to everyone but the
 * organization's owner. Runs nobody started (schedules, webhooks, workspace keys, indexing) are
 * attributed to the workspace's billed account, the owner, so a default on them would stop the
 * organization's automated work (SIM-1509). A cap set on the owner is deliberate, and applies.
 */
export function resolveOrgMemberUsageLimit(params: {
  defaultLimit: string | number | null
  memberRow: { usageLimit: string | null } | undefined
  isOwner: boolean
}): OrgMemberUsageLimit {
  const defaultLimit = readDollars(params.defaultLimit)
  const shared = { defaultLimit, isOrganizationOwner: params.isOwner }
  if (params.memberRow) {
    const memberLimit = readDollars(params.memberRow.usageLimit)
    return { limit: memberLimit, source: 'member', memberLimit, ...shared }
  }
  const limit = params.isOwner ? null : defaultLimit
  return {
    limit,
    source: limit === null ? 'none' : 'organization_default',
    memberLimit: null,
    ...shared,
  }
}

/** The caps an actor's usage in one workspace answers to (see {@link loadActorUsageCaps}). */
interface ActorUsageCaps {
  /** The workspace's monthly credit budget in dollars; null when the workspace has none. */
  workspaceBudget: { workspaceId: string; limit: number } | null
  member: OrgMemberUsageLimit
}

/**
 * Everything that caps an actor's usage in an organization workspace, in one query: the
 * workspace's credit budget, the actor's own member cap and the organization default (SIM-1156).
 * Which budget counts is {@link budgetAppliesTo}, the rule the ledger stamps by. With a budget, the budget alone applies; otherwise the member cap does.
 */
export async function loadActorUsageCaps(
  organizationId: string,
  workspaceId: string | null,
  userId: string,
  executor: DbOrTx = db
): Promise<ActorUsageCaps> {
  const [row] = await executor
    .select({
      defaultLimit: organization.defaultMemberUsageLimit,
      memberRowId: organizationMemberUsageLimit.id,
      memberLimit: organizationMemberUsageLimit.usageLimit,
      isOwner: isOrganizationOwner(organizationId, userId),
      budgetWorkspaceId: workspaceUsageBudget.workspaceId,
      budgetLimit: workspaceUsageBudget.usageLimit,
    })
    .from(organization)
    .leftJoin(
      workspaceUsageBudget,
      workspaceId === null ? sql`false` : budgetAppliesTo(workspaceId, organization.id)
    )
    .leftJoin(
      organizationMemberUsageLimit,
      and(
        eq(organizationMemberUsageLimit.organizationId, organization.id),
        eq(organizationMemberUsageLimit.userId, userId)
      )
    )
    .where(eq(organization.id, organizationId))
    .limit(1)

  const budgetLimit = readDollars(row?.budgetLimit ?? null)
  return {
    workspaceBudget:
      row?.budgetWorkspaceId && budgetLimit !== null
        ? { workspaceId: row.budgetWorkspaceId, limit: budgetLimit }
        : null,
    member: resolveOrgMemberUsageLimit({
      defaultLimit: row?.defaultLimit ?? null,
      memberRow: row?.memberRowId ? { usageLimit: row.memberLimit } : undefined,
      isOwner: row?.isOwner ?? false,
    }),
  }
}

/**
 * A workspace budget's usage in one budget month (dollars): the rows stamped with that workspace
 * and billed to the organization, by creation time. Index-only over
 * `usage_log_budget_workspace_created_at_idx`.
 */
export async function getWorkspaceBudgetUsage(
  organizationId: string,
  workspaceId: string,
  month: { start: Date; end: Date }
): Promise<number> {
  const [row] = await readLedgerBounded(db, (tx) =>
    tx
      .select({ cost: sql<string>`COALESCE(SUM(${usageLog.cost}), 0)` })
      .from(usageLog)
      .where(
        and(
          eq(usageLog.budgetWorkspaceId, workspaceId),
          eq(usageLog.billingEntityId, organizationId),
          gte(usageLog.createdAt, month.start),
          lt(usageLog.createdAt, month.end)
        )
      )
  )
  return Number.parseFloat(row?.cost ?? '0')
}

/**
 * Upsert or clear a member's own per-organization usage limit. A number sets a cap in dollars;
 * `'unlimited'` stores a null limit, exempting the member from the organization default; `null`
 * deletes the row so the member follows that default again.
 * The target need not be an organization `member` row, so external members are supported.
 */
export async function setOrgMemberUsageLimit(
  organizationId: string,
  userId: string,
  limitDollars: number | 'unlimited' | null,
  setBy?: string,
  executor: DbOrTx = db
): Promise<void> {
  if (limitDollars === null) {
    await executor
      .delete(organizationMemberUsageLimit)
      .where(
        and(
          eq(organizationMemberUsageLimit.organizationId, organizationId),
          eq(organizationMemberUsageLimit.userId, userId)
        )
      )
    logger.info('Cleared per-member usage limit', { organizationId, userId, setBy })
    return
  }

  const usageLimit = limitDollars === 'unlimited' ? null : limitDollars.toString()
  await executor
    .insert(organizationMemberUsageLimit)
    .values({
      id: generateId(),
      organizationId,
      userId,
      usageLimit,
      setBy: setBy ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [organizationMemberUsageLimit.organizationId, organizationMemberUsageLimit.userId],
      set: {
        usageLimit,
        setBy: setBy ?? null,
        updatedAt: new Date(),
      },
    })

  logger.info('Set per-member usage limit', { organizationId, userId, limitDollars, setBy })
}

/** A no-cap override ends with the membership; a numeric cap stays, as dropping it could loosen a limit. */
export async function clearOrgMemberUnlimitedOverrideTx(
  tx: DbOrTx,
  organizationId: string,
  userId: string
): Promise<void> {
  await tx
    .delete(organizationMemberUsageLimit)
    .where(
      and(
        eq(organizationMemberUsageLimit.organizationId, organizationId),
        eq(organizationMemberUsageLimit.userId, userId),
        isNull(organizationMemberUsageLimit.usageLimit)
      )
    )
}

/**
 * Ends the no-cap override of one person, or with no `userId` of everyone in the organization, who
 * is no longer a member-cap target ({@link isOrgMemberUsageLimitTarget}). Call it after the access
 * change. Two simultaneous removals of someone's last workspaces can leave the setting in place,
 * which only matters if they are invited back.
 */
export async function clearDepartedUnlimitedOverridesTx(
  tx: DbOrTx,
  organizationId: string,
  userId?: string
): Promise<void> {
  const person = organizationMemberUsageLimit.userId
  await tx
    .delete(organizationMemberUsageLimit)
    .where(
      and(
        eq(organizationMemberUsageLimit.organizationId, organizationId),
        isNull(organizationMemberUsageLimit.usageLimit),
        userId === undefined ? undefined : eq(person, userId),
        notExists(
          tx.select({ id: member.id }).from(member).where(isMemberOf(organizationId, person))
        ),
        notExists(
          tx
            .select({ id: permissions.id })
            .from(permissions)
            .innerJoin(workspace, eq(workspace.id, permissions.entityId))
            .where(hasWorkspaceAccessIn(organizationId, person))
        )
      )
    )
}

/** The organization's default member cap in dollars, or null when it sets none. */
export async function getOrgDefaultMemberUsageLimit(
  organizationId: string,
  executor: DbOrTx = db,
  options: { forUpdate?: boolean } = {}
): Promise<number | null> {
  const query = executor
    .select({ defaultLimit: organization.defaultMemberUsageLimit })
    .from(organization)
    .where(eq(organization.id, organizationId))
  const [row] = options.forUpdate ? await query.for('no key update').limit(1) : await query.limit(1)
  return readDollars(row?.defaultLimit ?? null)
}

/** Set or clear (`null`) the organization's default member cap in dollars. */
export async function setOrgDefaultMemberUsageLimit(
  organizationId: string,
  limitDollars: number | null,
  executor: DbOrTx = db
): Promise<void> {
  await executor
    .update(organization)
    .set({
      defaultMemberUsageLimit: limitDollars === null ? null : limitDollars.toString(),
      updatedAt: new Date(),
    })
    .where(eq(organization.id, organizationId))
  logger.info('Set default member usage limit', { organizationId, limitDollars })
}

/**
 * Sums an actor's member-cap usage against an immutable organization attribution snapshot
 * plus disjoint legacy rows that predate billing attribution.
 *
 * New rows use the captured organization and period directly. Legacy rows with
 * null billing attribution may use the workspace join only after that workspace
 * was assigned to the organization. The branches are disjoint, so an attributed
 * row can never be counted again through mutable workspace ownership. Each branch is its own
 * scan: the attributed one index-only over the period stamps, the legacy one over
 * `usage_log_legacy_user_created_at_idx`, so neither reads the other's rows from the heap.
 *
 * Rows stamped with a workspace budget counted against that budget, not the member cap, so their
 * sum is subtracted (SIM-1156). Only organization-attributed rows are ever stamped, so they all
 * fall in the first branch and are subtracted exactly once. Subtracting, rather than filtering
 * the main sum on the stamp, keeps both sums index-only: the stamp is not in the main index, and
 * the stamped sum reads `usage_log_budget_member_period_idx`.
 *
 * An enterprise reporting window counts attributed rows only. It can run a year, and one member
 * can write most of an organization's rows, so summing it here would read up to a year of ledger
 * on every run a capped member starts. Its gross usage is instead the shared per-member prefix
 * plus the member's rows since its cutoff ({@link readSoftMemberUsage}), the read the member pages
 * show, which lags the ledger no more than the organization's own usage gate does. Until a prefix
 * is stored (or while Redis is down) it sums the member's window exactly, as before.
 */
export async function getOrgMemberUsageForBillingPeriod(
  organizationId: string,
  userId: string,
  billingPeriod: UsageQueryPeriod
): Promise<number> {
  const isReporting = billingPeriod.source === 'reporting'
  const periodMatch = isReporting
    ? and(gte(usageLog.createdAt, billingPeriod.start), lt(usageLog.createdAt, billingPeriod.end))
    : and(
        eq(usageLog.billingPeriodStart, billingPeriod.start),
        eq(usageLog.billingPeriodEnd, billingPeriod.end)
      )
  const costSum = sql<string>`COALESCE(SUM(${usageLog.cost}), 0)`
  const budgetedRows = and(
    eq(usageLog.billingEntityId, organizationId),
    eq(usageLog.userId, userId),
    periodMatch,
    isNotNull(usageLog.budgetWorkspaceId)
  )

  if (isReporting) {
    const [usage, [budgeted]] = await Promise.all([
      readSoftMemberUsage({ type: 'organization', id: organizationId }, billingPeriod, [userId]),
      readLedgerBounded(db, (tx) =>
        tx.select({ cost: costSum }).from(usageLog).where(budgetedRows)
      ),
    ])
    return memberCapUsage(usage.get(userId) ?? 0, budgeted?.cost ?? '0')
  }

  const legacyRows = db
    .select({ cost: costSum })
    .from(usageLog)
    .innerJoin(workspace, eq(workspace.id, usageLog.workspaceId))
    .where(
      and(
        eq(usageLog.userId, userId),
        isNull(usageLog.billingEntityType),
        isNull(usageLog.billingEntityId),
        eq(workspace.organizationId, organizationId),
        or(
          isNull(workspace.organizationAssignedAt),
          gte(usageLog.createdAt, workspace.organizationAssignedAt)
        ),
        gte(usageLog.createdAt, billingPeriod.start),
        lt(usageLog.createdAt, billingPeriod.end)
      )
    )
  const [row] = await readLedgerBounded(db, (tx) =>
    tx
      .select({
        cost: sql<string>`${costSum} + (${legacyRows})`,
        budgetedCost: sql<string>`(SELECT ${costSum} FROM ${usageLog} WHERE ${budgetedRows})`,
      })
      .from(usageLog)
      .where(
        and(
          eq(usageLog.billingEntityType, 'organization'),
          eq(usageLog.billingEntityId, organizationId),
          periodMatch,
          eq(usageLog.userId, userId)
        )
      )
  )
  return memberCapUsage(row?.cost ?? '0', row?.budgetedCost ?? '0')
}

/** A member's usage net of what counted against workspace budgets, never below zero. */
function memberCapUsage(cost: string | number, budgetedCost: string): number {
  return toNumber(Decimal.max(0, toDecimal(cost).minus(toDecimal(budgetedCost))))
}

/**
 * Compute a member's current-period usage (dollars) against the organization
 * using the same reader enforcement uses, so admin/display surfaces can never
 * disagree with the cap check in {@link getOrgMemberUsageForBillingPeriod}.
 *
 * The current period is the org subscription window, falling back to the open
 * (all-time) window when the org has no resolvable period — matching how the
 * rest of the billing layer resolves a missing period.
 *
 * @param prefetchedSubscription - Pass an already-resolved org subscription
 *   (may be `null`) to skip the lookup. Omit to fetch it here.
 */
export async function getOrgMemberUsageForCurrentPeriod(
  organizationId: string,
  userId: string,
  prefetchedSubscription?: Awaited<ReturnType<typeof getOrganizationSubscription>>
): Promise<number> {
  const subscription =
    prefetchedSubscription === undefined
      ? await getOrganizationSubscription(organizationId)
      : prefetchedSubscription
  const billingPeriod = resolveSubscriptionUsagePeriod(subscription) ?? {
    ...defaultBillingPeriod(),
    source: 'default' as const,
  }

  return getOrgMemberUsageForBillingPeriod(organizationId, userId, billingPeriod)
}
