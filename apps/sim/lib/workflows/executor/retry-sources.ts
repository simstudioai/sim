import { db } from '@sim/db'
import {
  organization,
  webhook,
  workflowExecutionLogs,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import { resolveEffectivePiiRedaction } from '@/lib/billing/retention'
import { materializeExecutionData } from '@/lib/logs/execution/trace-store'

/** A run's log row as a retry first reads it, before its execution data is materialized. */
export interface RetrySourceRun {
  executionId: string
  workflowId: string | null
  status: string
  trigger: string
  deploymentVersionId: string | null
  executionData: unknown
}

/** The named runs that belong to this workspace; a run in another workspace is not returned. */
export async function listRetrySourceRuns(
  workspaceId: string,
  executionIds: string[]
): Promise<RetrySourceRun[]> {
  if (executionIds.length === 0) return []
  return db
    .select({
      executionId: workflowExecutionLogs.executionId,
      workflowId: workflowExecutionLogs.workflowId,
      status: workflowExecutionLogs.status,
      trigger: workflowExecutionLogs.trigger,
      deploymentVersionId: workflowExecutionLogs.deploymentVersionId,
      executionData: workflowExecutionLogs.executionData,
    })
    .from(workflowExecutionLogs)
    .where(
      and(
        eq(workflowExecutionLogs.workspaceId, workspaceId),
        inArray(workflowExecutionLogs.executionId, executionIds)
      )
    )
}

/** The run's full execution data, read back from object storage when the row points there. */
export async function materializeRetrySourceData(
  run: RetrySourceRun & { workflowId: string },
  workspaceId: string
): Promise<Record<string, unknown> | null> {
  return materializeExecutionData(run.executionData as Record<string, unknown> | null, {
    workspaceId,
    workflowId: run.workflowId,
    executionId: run.executionId,
  })
}

/**
 * The block a webhook or schedule run started from, by the webhook or schedule its
 * correlation names. Undefined when it names neither, or the row is gone: webhooks and
 * schedules are replaced when a workflow is deployed again.
 */
export async function findCorrelatedTriggerBlockId(
  workflowId: string,
  correlation: { webhookId?: string; scheduleId?: string }
): Promise<string | undefined> {
  if (correlation.webhookId) {
    const [row] = await db
      .select({ blockId: webhook.blockId })
      .from(webhook)
      .where(and(eq(webhook.id, correlation.webhookId), eq(webhook.workflowId, workflowId)))
      .limit(1)
    if (row?.blockId) return row.blockId
  }
  if (correlation.scheduleId) {
    const [row] = await db
      .select({ blockId: workflowSchedule.blockId })
      .from(workflowSchedule)
      .where(
        and(
          eq(workflowSchedule.id, correlation.scheduleId),
          eq(workflowSchedule.workflowId, workflowId)
        )
      )
      .limit(1)
    if (row?.blockId) return row.blockId
  }
  return undefined
}

/**
 * Whether the workspace masks personal data in saved logs now. Stands in for a log
 * written before it recorded what masking changed: such a log may hold masked values.
 */
export async function isWorkspaceLogMaskingEnabled(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ orgSettings: organization.dataRetentionSettings })
    .from(workspace)
    .leftJoin(organization, eq(organization.id, workspace.organizationId))
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!row) return false
  return resolveEffectivePiiRedaction({ orgSettings: row.orgSettings, workspaceId }).logs.enabled
}
