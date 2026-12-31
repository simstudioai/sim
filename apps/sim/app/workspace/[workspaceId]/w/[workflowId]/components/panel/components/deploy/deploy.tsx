'use client'

import { useState } from 'react'
import { Badge, Chip, toast, Tooltip } from '@sim/emcn'
import { useQueryClient } from '@tanstack/react-query'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { DeployModal } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/deploy-modal'
import {
  useDeployment,
  useDeploymentViewState,
  useDeployReadiness,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks'
import { useCurrentWorkflow } from '@/app/workspace/[workspaceId]/w/[workflowId]/hooks/use-current-workflow'
import { apiKeysQueryOptions } from '@/hooks/queries/api-key-list'
import { workflowMcpServersQueryOptions } from '@/hooks/queries/workflow-mcp-servers'
import { workspaceSettingsQueryOptions } from '@/hooks/queries/workspace'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

interface DeployProps {
  activeWorkflowId: string | null
  disabled?: boolean
  /**
   * Why deploying is paused for an admin while the workflow connection is down: deploy publishes
   * the saved draft, which is missing the edits that connection failed to save.
   */
  pausedReason?: string
}

/**
 * The Deploy chip and its modal. Render it only for a workspace admin, the one role that can
 * deploy; everyone else sees {@link DeployStatus}.
 */
export function Deploy({ activeWorkflowId, disabled = false, pausedReason }: DeployProps) {
  const queryClient = useQueryClient()
  const { workspaceId } = useWorkflowScope()
  const [isModalOpen, setIsModalOpen] = useState(false)
  const hydrationPhase = useWorkflowRegistry((state) => state.hydration.phase)
  const isRegistryLoading = hydrationPhase === 'idle' || hydrationPhase === 'state-loading'
  const { hasBlocks } = useCurrentWorkflow()

  const deployReadiness = useDeployReadiness(activeWorkflowId)

  /*
   * One derivation for the chip, the modal preview and the modal footer. They
   * previously each read their own mix of raw flags, which is how the preview
   * could say "Deploy your workflow to see a preview" while the version list
   * beneath it said `v1 (live)`.
   */
  const deployment = useDeploymentViewState({
    workflowId: activeWorkflowId,
    enabled: !isRegistryLoading,
    deployReadiness,
  })
  const { status: buttonStatus, isDeployed } = deployment
  const isDeploymentSettling = deployment.isSettling

  const { isDeploying, handleDeployClick } = useDeployment({
    workflowId: activeWorkflowId,
    isDeployed,
    deployReadiness,
  })

  const isEmpty = !hasBlocks()
  const isDisabled =
    disabled ||
    Boolean(pausedReason) ||
    isDeploying ||
    isEmpty ||
    /*
     * A click is interpreted against `isDeployed`: deployed opens the modal,
     * undeployed deploys. While that is unknown the click has no defined
     * meaning, and guessing "undeployed" would turn a failed info read into an
     * unintended new version.
     */
    buttonStatus === 'unknown' ||
    (!isDeployed && deployReadiness.isBlocked && !deployReadiness.isSyncing)

  const onDeployClick = async () => {
    if (isRegistryLoading || isDisabled || !activeWorkflowId) return

    if (isDeploymentSettling) {
      setIsModalOpen(true)
      return
    }

    const result = await handleDeployClick()
    if (result.shouldOpenModal) {
      setIsModalOpen(true)
    }
  }

  useRegisterGlobalCommands(() => [
    {
      id: 'deploy-workflow',
      handler: () => {
        /* The palette can't render a disabled state for this action yet, so a
           gated invocation reports the same reason the button's tooltip shows. */
        if (isRegistryLoading || isDisabled) {
          toast({
            message: isRegistryLoading
              ? 'Workflow is still loading'
              : (getDisabledReason() ?? (isDeploying ? 'Already deploying' : "Can't deploy yet")),
          })
          return
        }
        void onDeployClick()
      },
    },
  ])

  /** Why the button is disabled; `null` when the label says it all. */
  const getDisabledReason = (): string | null => {
    if (isEmpty) {
      return 'Add a block to deploy'
    }
    if (pausedReason) {
      return pausedReason
    }
    if (disabled) {
      return 'Workflow is locked'
    }
    if (isDeploymentSettling) {
      return 'Checking for changes…'
    }
    if (deployReadiness.isBlocked && !isDeployed) {
      return deployReadiness.tooltip
    }
    return null
  }

  const getButtonLabel = () => {
    /*
     * The label carries the busy state, matching every sibling control on this
     * surface (`{isUndeploying ? 'Undeploying…' : 'Undeploy'}` in the modal
     * footer) and the vocabulary `deployReadiness` already speaks. This chip was
     * the one button that announced nothing and merely went disabled.
     *
     * Scoped to the deploy action, which is bounded by the mutation. The
     * readiness states are deliberately NOT surfaced here: `saving` fires on
     * every settled keystroke, so rendering it would reintroduce exactly the
     * label churn this state machine exists to remove. Those stay in the
     * tooltip, where they explain why the button is disabled.
     */
    if (isDeploying) {
      return 'Deploying…'
    }

    switch (buttonStatus) {
      case 'changed':
        return 'Update'
      case 'live':
        return 'Live'
      /*
       * Only reachable before we know the workflow is deployed, so "Deploy" is
       * the answer rather than a guess we would have to take back.
       */
      default:
        return 'Deploy'
    }
  }

  const prefetchDeployModal = () => {
    if (!workspaceId || isRegistryLoading || isDisabled) return
    void Promise.all([
      queryClient.prefetchQuery(apiKeysQueryOptions(workspaceId, 'combined')),
      queryClient.prefetchQuery(workspaceSettingsQueryOptions(workspaceId)),
      queryClient.prefetchQuery(workflowMcpServersQueryOptions(workspaceId)),
    ])
  }

  const isChipDisabled = isRegistryLoading || isDisabled

  return (
    <>
      <Chip
        mobileCompact
        variant='border-shadow'
        onClick={onDeployClick}
        onMouseEnter={prefetchDeployModal}
        onFocus={prefetchDeployModal}
        disabled={isChipDisabled}
        disabledReason={getDisabledReason() ?? undefined}
      >
        {getButtonLabel()}
      </Chip>

      <DeployModal
        key={activeWorkflowId ?? 'no-workflow'}
        open={isModalOpen}
        onOpenChange={setIsModalOpen}
        workflowId={activeWorkflowId}
        deployment={deployment}
        deployReadiness={deployReadiness}
      />
    </>
  )
}

interface DeployStatusProps {
  activeWorkflowId: string | null
}

/**
 * The deployment status, read-only, for a member who can't deploy: Live, or Changes not live
 * when the draft differs from the live version. Nothing while the workflow is undeployed or its
 * status is unknown.
 */
export function DeployStatus({ activeWorkflowId }: DeployStatusProps) {
  const hydrationPhase = useWorkflowRegistry((state) => state.hydration.phase)
  const isRegistryLoading = hydrationPhase === 'idle' || hydrationPhase === 'state-loading'
  const deployReadiness = useDeployReadiness(activeWorkflowId)
  const { status } = useDeploymentViewState({
    workflowId: activeWorkflowId,
    enabled: !isRegistryLoading,
    deployReadiness,
  })

  if (status === 'live') {
    return (
      <Badge variant='green' dot className='self-center'>
        Live
      </Badge>
    )
  }
  if (status === 'changed') {
    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Badge variant='amber' dot className='cursor-default self-center'>
            Changes not live
          </Badge>
        </Tooltip.Trigger>
        <Tooltip.Content>A workspace admin deploys changes</Tooltip.Content>
      </Tooltip.Root>
    )
  }
  return null
}
