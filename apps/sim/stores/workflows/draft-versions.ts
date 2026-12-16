import { useOperationQueueStore } from '@/stores/operation-queue/store'
import { useWorkflowReconciliationStore } from '@/stores/workflow-reconciliation/store'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

/**
 * Version vector describing everything that can move workflow state under a
 * full-state snapshot while it is being fetched or held:
 * - `localOperation`: local edits enqueued (operation queue)
 * - `remoteApply`: remote collaborator ops applied to the stores
 * - `remoteUpdate`: external full reloads (workflow-updated / revert)
 */
export interface DraftSyncVersions {
  localOperation: number
  remoteApply: number
  remoteUpdate: number
}

/** Captures the current {@link DraftSyncVersions} for a workflow. */
export function captureDraftVersions(workflowId: string): DraftSyncVersions {
  const queueState = useOperationQueueStore.getState()
  return {
    localOperation: queueState.workflowOperationVersions[workflowId] ?? 0,
    remoteApply: queueState.remoteApplyVersions[workflowId] ?? 0,
    remoteUpdate: useWorkflowReconciliationStore.getState().remoteUpdateVersions[workflowId] ?? 0,
  }
}

/**
 * Hard guards shared by every snapshot application: the workflow is still
 * active, nothing local is pending or was enqueued since capture, no
 * reconciliation is in progress, and no external full reload
 * (workflow-updated / revert) landed since capture. Remote collaborator ops
 * (`remoteApply`) are deliberately NOT part of this core — the sync loop
 * treats them as a refetch signal rather than a refusal.
 */
export function canApplyServerSnapshot(
  workflowId: string,
  expected: Pick<DraftSyncVersions, 'localOperation' | 'remoteUpdate'>
): boolean {
  if (useWorkflowRegistry.getState().activeWorkflowId !== workflowId) return false
  const operationQueueState = useOperationQueueStore.getState()
  if (operationQueueState.hasPendingOperations(workflowId)) return false
  if (
    (operationQueueState.workflowOperationVersions[workflowId] ?? 0) !== expected.localOperation
  ) {
    return false
  }

  const reconciliation = useWorkflowReconciliationStore.getState()
  return (
    !reconciliation.pendingExternalUpdates[workflowId] &&
    !reconciliation.reconcilingWorkflows[workflowId] &&
    !reconciliation.reconciliationErrors[workflowId] &&
    (reconciliation.remoteUpdateVersions[workflowId] ?? 0) === expected.remoteUpdate
  )
}

/**
 * Whether a full-state snapshot captured alongside `versions` may still be
 * applied. Unlike the sync loop — which refetches when remote collaborator
 * ops land mid-fetch — this treats a `remoteApply` movement as a hard
 * refusal, because callers holding a fixed snapshot (e.g. the raw join-state
 * fallback) cannot refetch a fresher one.
 */
export function canApplyDraftSnapshot(workflowId: string, versions: DraftSyncVersions): boolean {
  return (
    canApplyServerSnapshot(workflowId, versions) &&
    (useOperationQueueStore.getState().remoteApplyVersions[workflowId] ?? 0) ===
      versions.remoteApply
  )
}
