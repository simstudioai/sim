import { useCallback, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { toastError } from '@/lib/api/client/error-toast'
import {
  releaseDeployAction,
  tryAcquireDeployAction,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/deploy-action-lock'
import { runPreDeployChecks } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/predeploy-checks'
import type { DeployReadiness } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/use-deploy-readiness'
import { useDeployWorkflow } from '@/hooks/queries/deployments'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { syncLocalDraftFromServer } from '@/stores/workflows/sync-local-draft'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'

const logger = createLogger('UseDeployment')

interface UseDeploymentProps {
  workflowId: string | null
  isDeployed: boolean
  deployReadiness: DeployReadiness
}

/**
 * Hook to manage the deploy button click in the editor header.
 * First deploy: runs pre-deploy checks, then deploys via mutation and opens modal.
 * Already deployed: opens modal directly (validation happens on Update in modal).
 */
export function useDeployment({ workflowId, isDeployed, deployReadiness }: UseDeploymentProps) {
  const { mutateAsync, isPending: isDeploying } = useDeployWorkflow()
  const [isFinalizingDeploy, setIsFinalizingDeploy] = useState(false)

  const handleDeployClick = useCallback(async () => {
    if (!workflowId) return { success: false, shouldOpenModal: false }

    if (isDeployed) {
      return { success: true, shouldOpenModal: true }
    }

    if (!tryAcquireDeployAction(workflowId)) {
      toast({ message: 'Deployment already in progress' })
      return { success: false, shouldOpenModal: false }
    }

    setIsFinalizingDeploy(true)
    try {
      const isReady = await deployReadiness.waitUntilReady()
      if (useWorkflowRegistry.getState().activeWorkflowId !== workflowId) {
        return { success: false, shouldOpenModal: false }
      }
      if (!isReady) {
        if (deployReadiness.status === 'error') {
          toast.error("Couldn't deploy workflow", { description: deployReadiness.tooltip })
        } else {
          toast({ message: deployReadiness.tooltip })
        }
        return { success: false, shouldOpenModal: false }
      }

      const { blocks, edges, loops, parallels } = useWorkflowStore.getState()
      const liveBlocks = mergeSubblockState(blocks, workflowId)
      const checkResult = runPreDeployChecks({
        blocks: liveBlocks,
        edges,
        loops,
        parallels,
        workflowId,
      })
      if (!checkResult.passed) {
        toast.error("Couldn't deploy workflow", { description: checkResult.error })
        return { success: false, shouldOpenModal: false }
      }

      try {
        await mutateAsync({ workflowId })
      } catch (error) {
        if (useWorkflowRegistry.getState().activeWorkflowId !== workflowId) {
          return { success: false, shouldOpenModal: false }
        }
        toastError("Couldn't deploy workflow", error)
        return { success: false, shouldOpenModal: false }
      }

      try {
        const syncedActiveWorkflow = await syncLocalDraftFromServer(workflowId)
        if (!syncedActiveWorkflow) {
          if (useWorkflowRegistry.getState().activeWorkflowId === workflowId) {
            logger.warn('Workflow deployed, but local draft sync was deferred', { workflowId })
            toast({ message: 'Workflow deployed, refresh if its status looks out of date' })
          }
          return { success: true, shouldOpenModal: false }
        }
      } catch (error) {
        if (useWorkflowRegistry.getState().activeWorkflowId !== workflowId) {
          return { success: true, shouldOpenModal: false }
        }
        logger.warn('Workflow deployed, but local draft sync failed', {
          workflowId,
          error: toError(error).message,
        })
        toast({ message: 'Workflow deployed, refresh if its status looks out of date' })
      }

      return { success: true, shouldOpenModal: true }
    } finally {
      releaseDeployAction(workflowId)
      setIsFinalizingDeploy(false)
    }
  }, [workflowId, isDeployed, deployReadiness, mutateAsync])

  return {
    isDeploying: isDeploying || isFinalizingDeploy,
    handleDeployClick,
  }
}
