import { workspaceForkWorkflowSync } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { WorkflowDeploymentOperation } from '@/lib/workflows/persistence/deployment-operations'

/** Records activation facts inside the deployment's fenced cutover transaction. */
export async function activateForkSyncProvenance(
  tx: DbOrTx,
  operation: WorkflowDeploymentOperation
): Promise<void> {
  const now = new Date()
  await tx
    .update(workspaceForkWorkflowSync)
    .set({ activatedAt: now })
    .where(
      and(
        eq(workspaceForkWorkflowSync.deploymentOperationId, operation.id),
        eq(workspaceForkWorkflowSync.targetWorkflowId, operation.workflowId),
        isNull(workspaceForkWorkflowSync.activatedAt)
      )
    )
  await tx
    .update(workspaceForkWorkflowSync)
    .set({ rolledBackAt: now })
    .where(
      and(
        eq(workspaceForkWorkflowSync.rollbackOperationId, operation.id),
        eq(workspaceForkWorkflowSync.targetWorkflowId, operation.workflowId),
        isNull(workspaceForkWorkflowSync.rolledBackAt)
      )
    )
}
