import { useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import {
  releaseDeployAction,
  tryAcquireDeployAction,
} from '@/components/workflow-editor/components/panel/components/deploy/hooks/deploy-action-lock'
import { runPreDeployChecks } from '@/components/workflow-editor/components/panel/components/deploy/hooks/predeploy-checks'
import type { DeployReadiness } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-deploy-readiness'
import { toast } from '@/lib/toast/sink'
import { useDeployWorkflow } from '@/hooks/queries/deployments'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { syncLocalDraftFromServer } from '@/stores/workflows/sync-local-draft'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const logger = createLogger('WorkflowDeploy')

/**
 * How a deploy ended. `error` is what to show the person; `null` means there is nothing to say,
 * because another deploy holds the lock or the editor moved to another workflow.
 */
export type DeployOutcome = { ok: true } | { ok: false; error: string | null }

/** Whether the editor still shows `workflowId`, so a settled deploy may still report to it. */
export const isStillActive = (workflowId: string) =>
  useWorkflowRegistry.getState().activeWorkflowId === workflowId

/** Post-activation warnings ride an `active` attempt, so the Live state alone would hide them. */
export function toastDeployWarnings(
  title: string,
  result: { latestDeploymentAttempt?: { status: string } | null; warnings?: string[] }
) {
  if (result.latestDeploymentAttempt?.status !== 'active' || !result.warnings?.length) return
  toast.warning(title, { description: result.warnings.join(' ') })
}

/**
 * The one deploy the Deploy button and the deployment dialog share. Every deploy waits for the
 * draft to be ready and runs the pre-deploy checks, a first deploy included, and holds the
 * workflow's deploy lock until it settles, so a second click cannot start a concurrent deploy.
 */
export function useWorkflowDeploy(workflowId: string | null, deployReadiness: DeployReadiness) {
  const deployMutation = useDeployWorkflow()
  const [isFinalizing, setIsFinalizing] = useState(false)

  const deploy = async ({ redeploy }: { redeploy: boolean }): Promise<DeployOutcome> => {
    if (!workflowId) return { ok: false, error: null }
    if (!tryAcquireDeployAction(workflowId)) return { ok: false, error: null }
    setIsFinalizing(true)
    try {
      const ready = await deployReadiness.waitUntilReady()
      if (!isStillActive(workflowId)) return { ok: false, error: null }
      if (!ready) return { ok: false, error: deployReadiness.tooltip }

      const { blocks, edges, loops, parallels } = useWorkflowStore.getState()
      const check = runPreDeployChecks({
        blocks: mergeSubblockState(blocks, workflowId),
        edges,
        loops,
        parallels,
        workflowId,
      })
      if (!check.passed) return { ok: false, error: check.error || 'Failed to validate workflow' }

      const result = await deployMutation.mutateAsync({ workflowId })
      if (result.latestDeploymentAttempt?.status === 'active') {
        try {
          await syncLocalDraftFromServer(workflowId)
        } catch (error) {
          if (isStillActive(workflowId))
            logger.warn('Workflow deployed, but local draft sync failed', {
              workflowId,
              error: toError(error).message,
            })
        }
      }
      if (isStillActive(workflowId))
        toastDeployWarnings(redeploy ? 'Workflow updated' : 'Workflow deployed', result)
      return { ok: true }
    } catch (error) {
      if (!isStillActive(workflowId)) return { ok: false, error: null }
      logger.error(redeploy ? 'Error updating deployment' : 'Error deploying workflow', { error })
      return {
        ok: false,
        error:
          toError(error).message ||
          (redeploy ? 'Failed to update deployment' : 'Failed to deploy workflow'),
      }
    } finally {
      releaseDeployAction(workflowId)
      setIsFinalizing(false)
    }
  }

  return { deploy, isDeploying: deployMutation.isPending || isFinalizing }
}
