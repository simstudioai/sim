import { db } from '@sim/db'
import { workspace, workspaceUsageBudget } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, isNull } from 'drizzle-orm'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { budgetAppliesTo } from '@/lib/billing/core/budget-rule'
import {
  resolveBudgetMonth,
  resolveSubscriptionUsagePeriodOrDefault,
} from '@/lib/billing/core/reporting-period'
import { getWorkspaceBudgetUsage, readDollars } from '@/lib/billing/organizations/member-limits'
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
 * The workspace's budget as `organizationId` set it, or null without one; a row left by another
 * organization (a move deletes it, so only a stale one) reads as no budget. With `forUpdate` the
 * row is locked until commit: take the workspace lock of {@link loadWorkspaceBudgetTarget} first.
 */
export async function readWorkspaceBudgetRow(
  executor: DbOrTx,
  organizationId: string,
  workspaceId: string,
  options: { forUpdate?: boolean } = {}
): Promise<{ limitDollars: number; updatedAt: Date } | null> {
  const query = executor
    .select({
      organizationId: workspaceUsageBudget.organizationId,
      usageLimit: workspaceUsageBudget.usageLimit,
      updatedAt: workspaceUsageBudget.updatedAt,
    })
    .from(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, workspaceId))
  const [row] = options.forUpdate ? await query.for('update').limit(1) : await query.limit(1)
  if (!row || row.organizationId !== organizationId) return null
  return { limitDollars: readDollars(row.usageLimit) ?? 0, updatedAt: row.updatedAt }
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
  const row = { organizationId, usageLimit: limitDollars.toString(), setBy, updatedAt: new Date() }
  await executor
    .insert(workspaceUsageBudget)
    .values({ workspaceId, ...row })
    .onConflictDoUpdate({ target: workspaceUsageBudget.workspaceId, set: row })
  logger.info('Set workspace credit budget', { organizationId, workspaceId, limitDollars, setBy })
}

/** Remove the workspace's credit budget, so its usage counts against member caps again. */
export async function clearWorkspaceBudget(executor: DbOrTx, workspaceId: string): Promise<void> {
  await executor
    .delete(workspaceUsageBudget)
    .where(eq(workspaceUsageBudget.workspaceId, workspaceId))
  logger.info('Cleared workspace credit budget', { workspaceId })
}

/** The budget month admission judges an organization's workspaces in now, `[start, end)`. */
async function resolveCurrentBudgetMonth(organizationId: string) {
  const subscription = await getOrganizationSubscription(organizationId, { onError: 'throw' })
  return resolveBudgetMonth(resolveSubscriptionUsagePeriodOrDefault(subscription))
}

/** Dollars counted against the workspace's budget in the current budget month, and that month. */
export async function getWorkspaceBudgetMonthUsage(organizationId: string, workspaceId: string) {
  const period = await resolveCurrentBudgetMonth(organizationId)
  return { period, used: await getWorkspaceBudgetUsage(organizationId, workspaceId, period) }
}

/**
 * The workspace's budget in dollars (null without one) and its standing in the current budget
 * month, read the way admission reads it: the budget that {@link budgetAppliesTo} the organization,
 * and the month {@link resolveBudgetMonth} slices from the organization's usage period. Usage
 * counts the rows stamped with this workspace, so it stays visible after the budget is cleared.
 * A workspace outside any organization (`organizationId` null) never has a budget.
 */
export async function getWorkspaceBudgetStatus(organizationId: string | null, workspaceId: string) {
  if (organizationId === null) {
    return {
      limit: null,
      used: 0,
      period: resolveBudgetMonth(resolveSubscriptionUsagePeriodOrDefault(null)),
    }
  }
  const [[budget], usage] = await Promise.all([
    db
      .select({ usageLimit: workspaceUsageBudget.usageLimit })
      .from(workspaceUsageBudget)
      .where(budgetAppliesTo(workspaceId, organizationId))
      .limit(1),
    getWorkspaceBudgetMonthUsage(organizationId, workspaceId),
  ])
  return { limit: readDollars(budget?.usageLimit ?? null), ...usage }
}
