import {
  type DeployButtonStatus,
  resolveDeployButtonStatus,
} from '@/components/workflow-editor/components/panel/components/deploy/hooks/deploy-button-status'
import { useChangeDetection } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-change-detection'
import { useChangeDetectionCanary } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-change-detection-canary'
import type { DeployReadiness } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-deploy-readiness'
import { useDeployedWorkflowState, useDeploymentInfo } from '@/hooks/queries/deployments'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

export interface DeploymentViewState {
  /** The single verdict every deploy surface renders from. */
  status: DeployButtonStatus
  isDeployed: boolean
  /** The active deployment's snapshot, or null while it is not in hand. */
  deployedState: WorkflowState | null
  /**
   * A snapshot is expected but has not arrived. Distinct from "there is no
   * snapshot": the difference is what separates a skeleton from telling the user
   * their workflow is not deployed.
   */
  isAwaitingSnapshot: boolean
  isSettling: boolean
}

interface UseDeploymentViewStateProps {
  workflowId: string | null
  enabled: boolean
  deployReadiness: DeployReadiness
}

/**
 * Owns every derived answer the deploy surface renders — the button's label, the
 * dialog's status and its footer — so they cannot disagree. A missing snapshot is
 * not evidence the workflow is undeployed, so no surface reads "not deployed" from
 * its absence; they read the one verdict this returns.
 */
export function useDeploymentViewState({
  workflowId,
  enabled,
  deployReadiness,
}: UseDeploymentViewStateProps): DeploymentViewState {
  const { data: deploymentInfo } = useDeploymentInfo(workflowId, { enabled })
  /* Undefined covers both "still loading" and "the request failed". */
  const isDeploymentInfoResolved = deploymentInfo !== undefined
  const isDeployed = deploymentInfo?.isDeployed ?? false

  const snapshotEnabled = Boolean(workflowId) && isDeployed && enabled
  const { data: deployedStateData, isLoading: isLoadingDeployedState } = useDeployedWorkflowState(
    workflowId,
    { enabled: snapshotEnabled }
  )
  const deployedState = snapshotEnabled ? (deployedStateData ?? null) : null

  /*
   * `isLoading` (no snapshot yet), NOT `isFetching`. A background refetch — which
   * `refetchOnWindowFocus` fires on every focus — still has the cached snapshot
   * to compare against, so treating it as loading blanked the answer and pushed
   * an already-correct "Update" back through "Live" and out again.
   */
  const { changeDetected, changedFields, isChangeDetectionSettling } = useChangeDetection({
    workflowId,
    deployedState,
    isLoadingDeployedState,
  })

  const serverNeedsRedeployment = snapshotEnabled ? deploymentInfo?.needsRedeployment : undefined

  const status = resolveDeployButtonStatus({
    workflowId,
    isDeploymentInfoResolved,
    isDeployed,
    isAwaitingFirstDeployedState: isLoadingDeployedState,
    clientChangeDetected: changeDetected,
    hasDeployedState: deployedState !== null,
    serverNeedsRedeployment,
  })

  const isSettling = isChangeDetectionSettling || deployReadiness.isSyncing

  useChangeDetectionCanary({
    workflowId,
    clientChangeDetected: changeDetected,
    clientChangedFields: changedFields,
    serverNeedsRedeployment,
    isSettling: isSettling || deployedState === null,
    isSettled: deployReadiness.status === 'ready',
  })

  return {
    status,
    isDeployed,
    deployedState,
    /*
     * "We cannot show you the live workflow yet" covers both a snapshot in
     * flight and not knowing whether one exists. Neither is evidence the
     * workflow is undeployed, so neither may render as that claim.
     */
    isAwaitingSnapshot: status === 'unknown' || (snapshotEnabled && deployedState === null),
    isSettling,
  }
}
