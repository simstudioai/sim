import { db } from '@sim/db'
import {
  pausedExecutions,
  resumeQueue,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workspace,
} from '@sim/db/schema'
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/pg-core'
import { getJobQueue } from '@/lib/core/async-jobs'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { WORKFLOW_EXECUTION_JOB_ID_PREFIX } from '@/lib/workflows/executor/execution-job-ids'
import {
  toWorkspaceApplicationContext,
  WORKSPACE_APPLICATION_CONTEXT_COLUMNS,
} from '@/lib/workspaces/application/context-row'

export interface ActiveWorkflowApplicationContext {
  workflowId: string
  workflow: typeof workflow.$inferSelect
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
  billedAccountUserId: string
}

export interface ActiveWorkflowRunApplicationContext extends ActiveWorkflowApplicationContext {
  runId: string
}

export interface ActiveWorkflowExecutionApplicationContext extends ActiveWorkflowRunApplicationContext {
  deploymentVersionId: string | null
}

export interface ActiveWorkflowDeploymentVersionApplicationContext extends ActiveWorkflowApplicationContext {
  deploymentVersionId: string
}

interface WorkflowContextRow {
  workflow: typeof workflow.$inferSelect | null
  workspace: Parameters<typeof toWorkspaceApplicationContext>[0] | null
}

/** Selects the workflow with its workspace; pair with a left join on {@link JOIN_ACTIVE_WORKSPACE}. */
const WORKFLOW_CONTEXT_SELECTION = { workflow, workspace: WORKSPACE_APPLICATION_CONTEXT_COLUMNS }

const JOIN_ACTIVE_WORKSPACE = and(
  eq(workspace.id, workflow.workspaceId),
  isNull(workspace.archivedAt)
)

const JOIN_ACTIVE_WORKFLOW = and(
  eq(workflow.id, workflowExecutionLogs.workflowId),
  isNull(workflow.archivedAt)
)

/** An absent workflow, a workspace mismatch, and an inactive workspace are the same not-found. */
function toWorkflowApplicationContext(
  row: WorkflowContextRow | undefined,
  assertedWorkspaceId: string | undefined
): ActiveWorkflowApplicationContext {
  const canonicalWorkflow = row?.workflow
  if (
    !canonicalWorkflow?.workspaceId ||
    (assertedWorkspaceId !== undefined && assertedWorkspaceId !== canonicalWorkflow.workspaceId) ||
    !row?.workspace?.id
  ) {
    throw new OrchestrationError('not_found', 'Workflow not found')
  }
  return {
    ...toWorkspaceApplicationContext(row.workspace),
    workflowId: canonicalWorkflow.id,
    workflow: canonicalWorkflow,
  }
}

async function resolveWorkflowApplicationContext(input: {
  workflowId: string
  assertedWorkspaceId?: string
  includeArchived: boolean
}): Promise<ActiveWorkflowApplicationContext> {
  const [row] = await db
    .select(WORKFLOW_CONTEXT_SELECTION)
    .from(workflow)
    .leftJoin(workspace, JOIN_ACTIVE_WORKSPACE)
    .where(
      and(
        eq(workflow.id, input.workflowId),
        input.includeArchived ? undefined : isNull(workflow.archivedAt)
      )
    )
    .limit(1)
  return toWorkflowApplicationContext(row, input.assertedWorkspaceId)
}

export async function resolveActiveWorkflowApplicationContext(input: {
  workflowId: string
  assertedWorkspaceId?: string
}): Promise<ActiveWorkflowApplicationContext> {
  return resolveWorkflowApplicationContext({ ...input, includeArchived: false })
}

/**
 * Canonical context for a workflow that may be archived.
 *
 * Separate from {@link resolveActiveWorkflowApplicationContext}, which excludes
 * archived rows by construction — a restore has to reach exactly the rows that
 * one hides.
 */
export async function resolveArchivedWorkflowApplicationContext(input: {
  workflowId: string
  assertedWorkspaceId?: string
}): Promise<ActiveWorkflowApplicationContext> {
  return resolveWorkflowApplicationContext({ ...input, includeArchived: true })
}

async function resolveCanonicalRunWorkflowId(runId: string): Promise<string | null> {
  const [logRows, pausedRows, resumeRows] = await Promise.all([
    db
      .select({ workflowId: workflowExecutionLogs.workflowId })
      .from(workflowExecutionLogs)
      .where(eq(workflowExecutionLogs.executionId, runId))
      .limit(1),
    db
      .select({ workflowId: pausedExecutions.workflowId })
      .from(pausedExecutions)
      .where(eq(pausedExecutions.executionId, runId))
      .limit(1),
    db
      .select({ workflowId: pausedExecutions.workflowId })
      .from(resumeQueue)
      .innerJoin(pausedExecutions, eq(resumeQueue.pausedExecutionId, pausedExecutions.id))
      .where(eq(resumeQueue.newExecutionId, runId))
      .limit(1),
  ])

  const canonicalIds = new Set(
    [logRows[0]?.workflowId, pausedRows[0]?.workflowId, resumeRows[0]?.workflowId].filter(
      (value): value is string => typeof value === 'string'
    )
  )

  if (canonicalIds.size > 1) {
    throw new Error(`Run ${runId} has conflicting canonical workflow bindings`)
  }
  if (canonicalIds.size === 1) return [...canonicalIds][0]

  const queue = await getJobQueue()
  const job = await queue.getJob(`${WORKFLOW_EXECUTION_JOB_ID_PREFIX}${runId}`)
  return job?.metadata.workflowId ?? null
}

export async function resolveActiveWorkflowRunApplicationContext(input: {
  runId: string
  assertedWorkflowId?: string
  assertedWorkspaceId?: string
}): Promise<ActiveWorkflowRunApplicationContext> {
  const workflowId = await resolveCanonicalRunWorkflowId(input.runId)
  if (!workflowId || (input.assertedWorkflowId && input.assertedWorkflowId !== workflowId)) {
    throw new OrchestrationError('not_found', 'Run not found')
  }

  const context = await resolveActiveWorkflowApplicationContext({
    workflowId,
    assertedWorkspaceId: input.assertedWorkspaceId,
  })
  return { ...context, runId: input.runId }
}

/** Resolves an execution that is currently running or waiting to resume from its durable log. */
export async function resolveActiveWorkflowExecutionApplicationContext(input: {
  runId: string
  assertedWorkflowId?: string
}): Promise<ActiveWorkflowExecutionApplicationContext> {
  const projection = (source: SQL.Aliased<'direct' | 'resumed'>) => ({
    source,
    workflowId: workflowExecutionLogs.workflowId,
    workspaceId: workflowExecutionLogs.workspaceId,
    deploymentVersionId: workflowExecutionLogs.deploymentVersionId,
    ...WORKFLOW_CONTEXT_SELECTION,
  })
  const liveStatus = inArray(workflowExecutionLogs.status, ['running', 'pending', 'paused'])
  const rows = await unionAll(
    db
      .select(projection(sql<'direct'>`'direct'`.as('source')))
      .from(workflowExecutionLogs)
      .leftJoin(workflow, JOIN_ACTIVE_WORKFLOW)
      .leftJoin(workspace, JOIN_ACTIVE_WORKSPACE)
      .where(and(eq(workflowExecutionLogs.executionId, input.runId), liveStatus))
      .limit(1),
    db
      .select(projection(sql<'resumed'>`'resumed'`.as('source')))
      .from(resumeQueue)
      .innerJoin(
        workflowExecutionLogs,
        eq(resumeQueue.parentExecutionId, workflowExecutionLogs.executionId)
      )
      .leftJoin(workflow, JOIN_ACTIVE_WORKFLOW)
      .leftJoin(workspace, JOIN_ACTIVE_WORKSPACE)
      .where(
        and(
          eq(resumeQueue.newExecutionId, input.runId),
          eq(resumeQueue.status, 'claimed'),
          liveStatus
        )
      )
      .limit(1)
  )
  const direct = rows.find((row) => row.source === 'direct')
  const resumed = rows.find((row) => row.source === 'resumed')
  if (
    direct &&
    resumed &&
    (resumed.workflowId !== direct.workflowId ||
      resumed.workspaceId !== direct.workspaceId ||
      resumed.deploymentVersionId !== direct.deploymentVersionId)
  ) {
    throw new Error(`Execution ${input.runId} has conflicting durable authority bindings`)
  }
  const run = direct ?? resumed

  if (
    !run?.workflowId ||
    (input.assertedWorkflowId !== undefined && input.assertedWorkflowId !== run.workflowId)
  ) {
    throw new OrchestrationError('not_found', 'Run not found')
  }

  return {
    ...toWorkflowApplicationContext(run, run.workspaceId),
    runId: input.runId,
    deploymentVersionId: run.deploymentVersionId,
  }
}

/** Resolves an immutable deployment version without requiring it to remain active. */
export async function resolveActiveWorkflowDeploymentVersionApplicationContext(input: {
  workflowId: string
  deploymentVersionId: string
  assertedWorkspaceId: string
}): Promise<ActiveWorkflowDeploymentVersionApplicationContext> {
  const context = await resolveActiveWorkflowApplicationContext({
    workflowId: input.workflowId,
    assertedWorkspaceId: input.assertedWorkspaceId,
  })
  const [version] = await db
    .select({ deploymentVersionId: workflowDeploymentVersion.id })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.id, input.deploymentVersionId),
        eq(workflowDeploymentVersion.workflowId, context.workflowId)
      )
    )
    .limit(1)

  if (!version) {
    throw new OrchestrationError('not_found', 'Workflow deployment version not found')
  }
  return { ...context, deploymentVersionId: version.deploymentVersionId }
}
