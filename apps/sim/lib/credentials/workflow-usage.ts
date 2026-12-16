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
 * snapshots. Only the active version of each deployed, unarchived workflow is read; editor-only
 * references are left out because they do not run unattended.
 */
export async function listDeployedWorkflowsUsingCredential(params: {
  workspaceId: string
  credentialId: string
  limit: number
}): Promise<CredentialWorkflowUsageResult> {
  const needle = `%${escapeLikePattern(params.credentialId)}%`
  const rows = await db.execute<UsageRow>(sql`
    WITH active_versions AS MATERIALIZED (
      SELECT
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
      ) AS has_active_schedule,
      COUNT(*) OVER () AS total
    FROM active_versions
    WHERE state::text LIKE ${needle}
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
