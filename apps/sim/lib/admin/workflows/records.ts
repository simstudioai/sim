import { workflow } from '@sim/db/schema'
import { getActiveWorkflowRecord } from '@sim/platform-authz/workflow'
import type { InferSelectModel } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'

type AdminWorkflowSource = Pick<
  InferSelectModel<typeof workflow>,
  | 'id'
  | 'name'
  | 'description'
  | 'workspaceId'
  | 'folderId'
  | 'isDeployed'
  | 'deployedAt'
  | 'runCount'
  | 'lastRunAt'
  | 'createdAt'
  | 'updatedAt'
>

export const adminWorkflowColumns = {
  id: workflow.id,
  name: workflow.name,
  description: workflow.description,
  workspaceId: workflow.workspaceId,
  folderId: workflow.folderId,
  isDeployed: workflow.isDeployed,
  deployedAt: workflow.deployedAt,
  runCount: workflow.runCount,
  lastRunAt: workflow.lastRunAt,
  createdAt: workflow.createdAt,
  updatedAt: workflow.updatedAt,
}

export function toAdminWorkflow(row: AdminWorkflowSource) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    workspaceId: row.workspaceId,
    folderId: row.folderId,
    isDeployed: row.isDeployed,
    deployedAt: row.deployedAt?.toISOString() ?? null,
    runCount: row.runCount,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The active (non-archived) workflow, or a 404. */
export async function requireActiveWorkflow(workflowId: string) {
  const record = await getActiveWorkflowRecord(workflowId)
  if (!record) throw new OrchestrationError('not_found', 'Workflow not found')
  return record
}
