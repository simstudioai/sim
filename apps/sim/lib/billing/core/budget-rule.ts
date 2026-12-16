import { workspace, workspaceUsageBudget } from '@sim/db/schema'
import { type AnyColumn, eq, type SQL, sql } from 'drizzle-orm'

/**
 * Whether a `workspace_usage_budget` row is the credit budget for `workspaceId` billed to
 * `organizationId` (SIM-1156): the row was set by that organization, and its workspace still
 * belongs to it. Admission (`loadActorUsageCaps`) and the ledger stamp (`recordUsage`) both use
 * this one rule, so the cap that admitted a run is always the one its rows count against.
 */
export function budgetAppliesTo(workspaceId: string, organizationId: string | AnyColumn): SQL {
  return sql`${eq(workspaceUsageBudget.workspaceId, workspaceId)}
    AND ${eq(workspaceUsageBudget.organizationId, organizationId)}
    AND EXISTS (
      SELECT 1 FROM ${workspace}
      WHERE ${workspace.id} = ${workspaceUsageBudget.workspaceId}
        AND ${workspace.organizationId} = ${workspaceUsageBudget.organizationId}
    )`
}
