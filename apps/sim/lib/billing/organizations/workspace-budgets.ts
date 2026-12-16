import { db } from '@sim/db'
import { workspace, workspaceUsageBudget } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, isNull } from 'drizzle-orm'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { budgetAppliesTo } from '@/lib/billing/core/budget-rule'
import {
  resolveBudgetMonth,
  resolveSubscriptionUsagePeriod,
} from '@/lib/billing/core/reporting-period'
import { getWorkspaceBudgetUsage } from '@/lib/billing/organizations/member-limits'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('WorkspaceBudgets')

/** A live workspace of the organization that a credit budget could be written for. */
interface WorkspaceBudgetTarget {
  /** A member's own workspace (or a retired one), which never takes a budget. */
  isMemberWorkspace: boolean
}

/**
 * The organization's unarchived workspace `workspaceId`, or null when it is not one. With `lock`
 * the workspace row is held FOR SHARE until commit, so a move to another organization, an archive
 * or a member assignment, which all update the row, waits for the budget write.
 */
export async function loadWorkspaceBudgetTarget(
  organizationId: string,
  workspaceId: string,
  options: { executor?: DbOrTx; lock?: boolean } = {}
): Promise<WorkspaceBudgetTarget | null> {
  const query = (options.executor ?? db)
    .select({ memberUserId: workspace.memberUserId, retiredAt: workspace.retiredAt })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        eq(workspace.organizationId, organizationId),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  const [row] = options.lock ? await query.for('share') : await query
  if (!row) return null
  return { isMemberWorkspace: row.memberUserId !== null || row.retiredAt !== null }
}

/**
 * The workspace's budget in dollars, or null without one. Call under the workspace lock taken by
 * {@link loadWorkspaceBudgetTarget}: the row is locked FOR UPDATE, and a row left by another
 * organization (a move deletes it, so only a stale one) reads as no budget.
 */
export async function getWorkspaceBudgetLimitForUpdate(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string
): Promise<number | null> {
  const [row] = await executor
    .select({
      organizationId: workspaceUsageBudget.organizationId,
      usageLimit: workspaceUsageBudget.usageLimit,
    })
    .from(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, workspaceId))
    .for('update')
    .limit(1)
  if (!row || row.organizationId !== organizationId) return null
  return toNumber(toDecimal(row.usageLimit))
}

/** Set the workspace's monthly credit budget in dollars, replacing any it had. */
export async function setWorkspaceBudget(
  executor: DbOrTx,
  params: {
    organizationId: string
    workspaceId: string
    limitDollars: number
    setBy: string | null
  }
): Promise<void> {
  const { organizationId, workspaceId, limitDollars, setBy } = params
  const now = new Date()
  await executor
    .insert(workspaceUsageBudget)
    .values({
      workspaceId,
      organizationId,
      usageLimit: limitDollars.toString(),
      setBy,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: workspaceUsageBudget.workspaceId,
      set: { organizationId, usageLimit: limitDollars.toString(), setBy, updatedAt: now },
    })
  logger.info('Set workspace credit budget', { organizationId, workspaceId, limitDollars, setBy })
}

/** Remove the workspace's credit budget, so its usage counts against member caps again. */
export async function clearWorkspaceBudget(executor: DbOrTx, workspaceId: string): Promise<void> {
  await executor
    .delete(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, workspaceId))
  logger.info('Cleared workspace credit budget', { workspaceId })
}

export interface WorkspaceBudgetStatus {
  /** The budget in dollars, or null when the workspace has none. */
  limit: number | null
  /** Dollars counted against the workspace's budget in `period`. */
  used: number
  /** The budget month admission judges the workspace in now, `[start, end)`. */
  period: { start: Date; end: Date }
}

/** The open window a payer without a resolvable usage period is billed in. */
function openUsagePeriod() {
  return { ...defaultBillingPeriod(), source: 'default' as const }
}

/**
 * The workspace's budget and its standing in the current budget month, read the way admission
 * reads it: the budget that {@link budgetAppliesTo} the organization, and the month
 * {@link resolveBudgetMonth} slices from the organization's usage period. Usage counts the rows
 * stamped with this workspace, so it stays visible after the budget is cleared. A workspace
 * outside any organization (`organizationId` null) never has a budget.
 */
export async function getWorkspaceBudgetStatus(
  organizationId: string | null,
  workspaceId: string
): Promise<WorkspaceBudgetStatus> {
  if (organizationId === null) {
    return { limit: null, used: 0, period: resolveBudgetMonth(openUsagePeriod()) }
  }
  const [[budget], subscription] = await Promise.all([
    db
      .select({ usageLimit: workspaceUsageBudget.usageLimit })
      .from(workspaceUsageBudget)
      .where(budgetAppliesTo(workspaceId, organizationId))
      .limit(1),
    getOrganizationSubscription(organizationId, { onError: 'throw' }),
  ])
  const period = resolveBudgetMonth(
    resolveSubscriptionUsagePeriod(subscription) ?? openUsagePeriod()
  )
  return {
    limit: budget ? toNumber(toDecimal(budget.usageLimit)) : null,
    used: await getWorkspaceBudgetUsage(organizationId, workspaceId, period),
    period,
  }
}
