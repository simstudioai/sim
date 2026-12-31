import { db } from '@sim/db'
import * as schema from '@sim/db/schema'
import { escapeLikePattern } from '@sim/utils/string'
import { sql } from 'drizzle-orm'

interface CredentialWorkflowUsage {
  workflowId: string
  workflowName: string
  /** The live version runs on an active schedule, so it fails unattended once the credential is gone. */
  hasActiveSchedule: boolean
}

export interface CredentialWorkflowUsageResult {
  workflows: CredentialWorkflowUsage[]
  /** Every matching workflow, including those past `limit`. */
  total: number
}

function likeNeedle(id: string) {
  return `%${escapeLikePattern(id)}%`
}

interface UsageRow extends Record<string, unknown> {
  workflow_id: string
  workflow_name: string
  has_active_schedule: boolean
  total: number | string
}

/**
 * Lists the deployed workflows in a workspace whose active version references `credentialId`:
 * the runs that fail once it is deleted. Scheduled workflows first, then by name, capped at
 * `limit`. Only this workspace is read, even for an organization-level token other workspaces
 * may also use.
 *
 * Same shape as the deletion path's scan: the workspace's rows are materialized before the text
 * match, so Postgres cannot push `LIKE` below the workspace join and detoast every tenant's
 * snapshots. Only the active version of each deployed, unarchived workflow is read, picked as
 * the runtime picks it (newest active row) so a workflow is never counted twice; editor-only
 * references are left out because they do not run unattended.
 *
 * `legacyAccountId` also matches states that still hold an OAuth credential's `account.id`,
 * which deployed-state loading remaps to the credential; disconnecting deletes that account, so
 * those runs break as well.
 */
export async function listDeployedWorkflowsUsingCredential(params: {
  workspaceId: string
  credentialId: string
  legacyAccountId: string | null
  limit: number
}): Promise<CredentialWorkflowUsageResult> {
  const matchesReference = params.legacyAccountId
    ? sql`(state::text LIKE ${likeNeedle(params.credentialId)} OR state::text LIKE ${likeNeedle(params.legacyAccountId)})`
    : sql`state::text LIKE ${likeNeedle(params.credentialId)}`
  const rows = await db.execute<UsageRow>(sql`
    WITH active_versions AS MATERIALIZED (
      SELECT DISTINCT ON (${schema.workflow.id})
        ${schema.workflow.id} AS workflow_id,
        ${schema.workflow.name} AS workflow_name,
        ${schema.workflowDeploymentVersion.id} AS version_id,
        ${schema.workflowDeploymentVersion.state} AS state
      FROM ${schema.workflow}
      INNER JOIN ${schema.workflowDeploymentVersion}
        ON ${schema.workflowDeploymentVersion.workflowId} = ${schema.workflow.id}
        AND ${schema.workflowDeploymentVersion.isActive} = true
      WHERE ${schema.workflow.workspaceId} = ${params.workspaceId}
        AND ${schema.workflow.isDeployed} = true
        AND ${schema.workflow.archivedAt} IS NULL
      ORDER BY
        ${schema.workflow.id},
        ${schema.workflowDeploymentVersion.createdAt} DESC,
        ${schema.workflowDeploymentVersion.id} DESC
    )
    SELECT
      workflow_id,
      workflow_name,
      EXISTS (
        SELECT 1 FROM ${schema.workflowSchedule}
        WHERE ${schema.workflowSchedule.workflowId} = active_versions.workflow_id
          AND ${schema.workflowSchedule.deploymentVersionId} = active_versions.version_id
          AND ${schema.workflowSchedule.status} = 'active'
          AND ${schema.workflowSchedule.archivedAt} IS NULL
          AND (${schema.workflowSchedule.sourceType} = 'workflow' OR ${schema.workflowSchedule.sourceType} IS NULL)
      ) AS has_active_schedule,
      COUNT(*) OVER () AS total
    FROM active_versions
    WHERE ${matchesReference}
    ORDER BY has_active_schedule DESC, workflow_name, workflow_id
    LIMIT ${params.limit}
  `)

  return {
    workflows: rows.map((row) => ({
      workflowId: row.workflow_id,
      workflowName: row.workflow_name,
      hasActiveSchedule: row.has_active_schedule,
    })),
    total: rows[0] ? Number(rows[0].total) : 0,
  }
}
