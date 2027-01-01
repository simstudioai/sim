'use client'

import { useEffect, useId, useRef, useState } from 'react'
import {
  Badge,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalTabs,
  ChipSwitch,
  OverflowText,
  Spinner,
  toast,
  Tooltip,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { DeploymentOperationSummary } from '@/lib/api/contracts/deployments'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { getInputFormatExample as getInputFormatExampleUtil } from '@/lib/workflows/operations/deployment-utils'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { CreateApiKeyModal } from '@/app/workspace/[workspaceId]/settings/components/api-keys/create-api-key-modal'
import { CreateWorkflowMcpServerModal } from '@/app/workspace/[workspaceId]/settings/components/workflow-mcp-servers/components/create-workflow-mcp-server-modal'
import {
  ApiDeploy,
  ChatDeploy,
  type ExistingChat,
  GeneralDeploy,
  McpDeploy,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components'
import { ApiInfoModal } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/components/api-info-modal'
import {
  releaseDeployAction,
  tryAcquireDeployAction,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/deploy-action-lock'
import { runPreDeployChecks } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/predeploy-checks'
import type { DeployReadiness } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/use-deploy-readiness'
import type { DeploymentViewState } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/use-deployment-view-state'
import { normalizeName, startsWithUuid } from '@/executor/constants'
import { useApiKeys } from '@/hooks/queries/api-keys'
import {
  invalidateDeploymentQueries,
  useActivateDeploymentVersion,
  useChatDeploymentInfo,
  useDeploymentInfo,
  useDeploymentVersions,
  useDeployWorkflow,
  useUndeployWorkflow,
} from '@/hooks/queries/deployments'
import { useWorkflowMcpServers } from '@/hooks/queries/workflow-mcp-servers'
import { useWorkflowMap } from '@/hooks/queries/workflows'
import { useWorkspaceSettings } from '@/hooks/queries/workspace'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { syncLocalDraftFromServer } from '@/stores/workflows/sync-local-draft'
import { mergeSubblockState } from '@/stores/workflows/utils'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('DeployModal')

const EMPTY_CHAT_FORM_REASON = 'Add a URL'

interface DeployModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workflowId: string | null
  /** The one derived deployment verdict, shared with the deploy chip. */
  deployment: DeploymentViewState
  deployedState?: WorkflowState | null
  deployReadiness: DeployReadiness
}

interface WorkflowDeploymentInfoUI {
  isDeployed: boolean
  deployedAt?: string
  apiKey: string
  endpoint: string
  exampleCommand: string
  needsRedeployment: boolean
  isPublicApi: boolean
}

type TabView = 'general' | 'api' | 'chat' | 'mcp'

const DEPLOY_MODAL_TABS = new Set<TabView>(['general', 'api', 'chat', 'mcp'])

function isDeployModalTab(value: unknown): value is TabView {
  return typeof value === 'string' && DEPLOY_MODAL_TABS.has(value as TabView)
}

export function DeployModal({
  open,
  onOpenChange,
  workflowId,
  deployment,
  deployReadiness,
}: DeployModalProps) {
  const descriptionId = useId()
  const {
    status: deploymentStatus,
    isDeployed: isDeployedProp,
    deployedState,
    isAwaitingSnapshot,
    isSettling: isDeploymentSettling,
  } = deployment
  const needsRedeployment = deploymentStatus === 'changed'
  /* A snapshot that is expected but absent reads as loading everywhere. */
  const isLoadingDeployedState = isAwaitingSnapshot
  const queryClient = useQueryClient()
  const { workspaceId } = useWorkflowScope()
  const { navigateToSettings } = useSettingsNavigation()
  const isDeployed = isDeployedProp
  const { data: workflowMap = {} } = useWorkflowMap(workspaceId)
  const workflowMetadata = workflowId ? workflowMap[workflowId] : undefined
  const workflowWorkspaceId = workflowMetadata?.workspaceId ?? null
  const [activeTab, setActiveTab] = useState<TabView>('general')
  const [chatSubmitting, setChatSubmitting] = useState(false)
  const [deployError, setDeployError] = useState<string | null>(null)
  const [isFinalizingDeploy, setIsFinalizingDeploy] = useState(false)
  const [isActivatingVersion, setIsActivatingVersion] = useState(false)
  /** Starts at the empty form's reason, so Launch chat stays off until the form reports. */
  const [chatDisabledReason, setChatDisabledReason] = useState<string | null>(
    EMPTY_CHAT_FORM_REASON
  )
  const [selectedStreamingOutputs, setSelectedStreamingOutputs] = useState<string[]>([])

  const [undeployTargetWorkflowId, setUndeployTargetWorkflowId] = useState<string | null>(null)
  const [mcpToolSubmitting, setMcpToolSubmitting] = useState(false)
  const [mcpToolCanSave, setMcpToolCanSave] = useState(false)
  const [mcpToolSaveDisabledReason, setMcpToolSaveDisabledReason] = useState<string | null>(null)
  const [mcpActiveServerId, setMcpActiveServerId] = useState<string | null>(null)

  const [chatSuccess, setChatSuccess] = useState(false)
  const chatSuccessTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deployActionIdRef = useRef(0)
  const activateVersionInFlightRef = useRef(false)

  const [isCreateKeyModalOpen, setIsCreateKeyModalOpen] = useState(false)
  const [isCreateMcpServerOpen, setIsCreateMcpServerOpen] = useState(false)
  const [isApiInfoModalOpen, setIsApiInfoModalOpen] = useState(false)
  const { isCapabilityAllowed, isPublicApiDisabled } = usePermissionConfig()
  const visibleTabs = [
    { value: 'general', label: 'General' },
    ...(isCapabilityAllowed('deploy.api') ? [{ value: 'api', label: 'API' }] : []),
    ...(isCapabilityAllowed('deploy.mcp') ? [{ value: 'mcp', label: 'MCP' }] : []),
    ...(isCapabilityAllowed('deploy.chat') ? [{ value: 'chat', label: 'Chat' }] : []),
  ]
  const { data: apiKeysData, isLoading: isLoadingKeys } = useApiKeys(
    workflowWorkspaceId || '',
    'combined',
    { enabled: open }
  )
  const { data: workspaceSettingsData, isLoading: isLoadingSettings } = useWorkspaceSettings(
    workflowWorkspaceId || '',
    { enabled: open }
  )
  const apiKeyWorkspaceKeys = apiKeysData?.workspaceKeys || []
  const apiKeyPersonalKeys = apiKeysData?.personalKeys || []
  /** A personal key is offered only where it would work: the workspace allows them and no group withholds them. */
  const allowPersonalApiKeys =
    (workspaceSettingsData?.workspace?.allowPersonalApiKeys ?? true) &&
    isCapabilityAllowed('personal_api_key.use')
  const defaultKeyType = allowPersonalApiKeys ? 'personal' : 'workspace'
  const isApiKeysLoading = isLoadingKeys || isLoadingSettings

  const deploymentInfoQuery = useDeploymentInfo(workflowId, { enabled: open })
  const { data: deploymentInfoData, isLoading: isLoadingDeploymentInfo } = deploymentInfoQuery

  const { data: versionsData, isLoading: versionsLoading } = useDeploymentVersions(workflowId, {
    enabled: open,
  })

  const {
    isLoading: isLoadingChat,
    chatExists,
    existingChat,
    refetch: refetchChatInfo,
  } = useChatDeploymentInfo(workflowId, { enabled: open })

  const { data: mcpServers = [], isLoading: isLoadingMcpServers } = useWorkflowMcpServers(
    workflowWorkspaceId || '',
    { enabled: open }
  )
  const hasMcpServers = mcpServers.length > 0

  const deployMutation = useDeployWorkflow()
  const undeployMutation = useUndeployWorkflow()
  const activateVersionMutation = useActivateDeploymentVersion()

  const versions = versionsData?.versions ?? []
  const deploymentAttemptStatus = deploymentInfoData?.latestDeploymentAttempt?.status
  const attemptErrorMessage =
    deploymentInfoData?.latestDeploymentAttempt?.error?.message ??
    (deploymentAttemptStatus === 'failed' ? 'Deployment failed' : null)

  const isWorkflowStillActive = (targetWorkflowId: string) => {
    return useWorkflowRegistry.getState().activeWorkflowId === targetWorkflowId
  }

  const syncDraftAfterDeploy = async (): Promise<void> => {
    if (!workflowId) return

    try {
      await syncLocalDraftFromServer(workflowId)
    } catch (error) {
      if (!isWorkflowStillActive(workflowId)) return
      logger.warn('Workflow deployed, but local draft sync failed', {
        workflowId,
        error: toError(error).message,
      })
    }
  }

  /**
   * Post-activation warnings (dead-lettered or still-queued side effects)
   * arrive with an `active` attempt, so the Live badge gives no signal —
   * surface them as a toast. Pending/failed attempts are excluded: the
   * status badge already covers those.
   */
  const toastPostActivationWarnings = (
    title: string,
    result: { latestDeploymentAttempt?: { status: string } | null; warnings?: string[] }
  ) => {
    if (result.latestDeploymentAttempt?.status !== 'active') return
    if (!result.warnings?.length) return
    toast.warning(title, { description: result.warnings.join(' ') })
  }

  useEffect(() => {
    return () => {
      deployActionIdRef.current += 1
      if (workflowId) releaseDeployAction(workflowId)
    }
  }, [workflowId])

  const getApiKeyLabel = (value?: string | null) => {
    if (value && value.trim().length > 0) {
      return value
    }
    return workflowWorkspaceId ? 'Workspace API keys' : 'Personal API keys'
  }

  const getApiHeaderPlaceholder = () =>
    workflowWorkspaceId ? 'YOUR_WORKSPACE_API_KEY' : 'YOUR_PERSONAL_API_KEY'

  const getInputFormatExample = (includeStreaming = false) => {
    const inputFormatExample = getInputFormatExampleUtil(includeStreaming, selectedStreamingOutputs)
    if (!inputFormatExample) return ''

    const match = inputFormatExample.match(/-d\s*'([\s\S]*)'/)
    if (!match) {
      throw new Error(`Invalid workflow input example: ${inputFormatExample}`)
    }

    const legacyBody = JSON.parse(match[1]) as Record<string, unknown>
    const { stream, selectedOutputs, ...input } = legacyBody
    return ` -d '${JSON.stringify({
      input,
      ...(stream === true ? { stream: true } : {}),
      ...(Array.isArray(selectedOutputs) ? { selectedOutputs } : {}),
    })}'`
  }

  const deploymentInfo: WorkflowDeploymentInfoUI | null = (() => {
    if (!deploymentInfoData?.isDeployed || !workflowId) {
      return null
    }

    const endpoint = `${getBaseUrl()}/api/v2/workflows/${workflowId}/execute`
    const inputFormatExample = getInputFormatExample(selectedStreamingOutputs.length > 0)
    const placeholderKey = getApiHeaderPlaceholder()

    return {
      isDeployed: deploymentInfoData.isDeployed,
      deployedAt: deploymentInfoData.deployedAt ?? undefined,
      apiKey: getApiKeyLabel(deploymentInfoData.apiKey),
      endpoint,
      exampleCommand: `curl -X POST -H "X-API-Key: ${placeholderKey}" -H "Content-Type: application/json"${inputFormatExample} ${endpoint}`,
      needsRedeployment: deploymentInfoData.needsRedeployment,
      isPublicApi: isPublicApiDisabled ? false : (deploymentInfoData.isPublicApi ?? false),
    }
  })()

  const selectedStreamingOutputsRef = useRef(selectedStreamingOutputs)
  selectedStreamingOutputsRef.current = selectedStreamingOutputs

  useEffect(() => {
    if (!open || !workflowId) return

    setDeployError(null)
    setChatSuccess(false)

    const currentOutputs = selectedStreamingOutputsRef.current
    /** The API tab checks a public workflow's selection itself, against the live version. */
    if (currentOutputs.length > 0 && !deploymentInfo?.isPublicApi) {
      const blocks = Object.values(useWorkflowStore.getState().blocks)
      const validOutputs = currentOutputs.filter((outputId) => {
        if (startsWithUuid(outputId)) {
          const underscoreIndex = outputId.indexOf('_')
          if (underscoreIndex === -1) return false
          const blockId = outputId.substring(0, underscoreIndex)
          return blocks.some((b) => b.id === blockId)
        }
        const parts = outputId.split('.')
        if (parts.length >= 2) {
          const blockName = parts[0]
          return blocks.some((b) => b.name && normalizeName(b.name) === blockName.toLowerCase())
        }
        return true
      })
      if (validOutputs.length !== currentOutputs.length) {
        setSelectedStreamingOutputs(validOutputs)
      }
    }

    return () => {
      if (chatSuccessTimeoutRef.current) {
        clearTimeout(chatSuccessTimeoutRef.current)
      }
    }
  }, [open, workflowId])

  useEffect(() => {
    const handleOpenDeployModal = (event: Event) => {
      const customEvent = event as CustomEvent<{ tab?: unknown }>
      onOpenChange(true)
      if (isDeployModalTab(customEvent.detail?.tab)) {
        setActiveTab(customEvent.detail.tab)
      }
    }

    window.addEventListener('open-deploy-modal', handleOpenDeployModal)

    return () => {
      window.removeEventListener('open-deploy-modal', handleOpenDeployModal)
    }
  }, [onOpenChange])

  const onDeploy = async () => {
    if (!workflowId) return
    if (!tryAcquireDeployAction(workflowId)) return

    const actionId = deployActionIdRef.current + 1
    deployActionIdRef.current = actionId
    setIsFinalizingDeploy(true)
    setDeployError(null)

    try {
      if (!(await deployReadiness.waitUntilReady())) {
        if (!isWorkflowStillActive(workflowId) || deployActionIdRef.current !== actionId) return
        setDeployError(deployReadiness.tooltip)
        return
      }
      if (!isWorkflowStillActive(workflowId) || deployActionIdRef.current !== actionId) return

      try {
        const result = await deployMutation.mutateAsync({ workflowId })
        if (result.latestDeploymentAttempt?.status === 'active') {
          await syncDraftAfterDeploy()
        }
        if (isWorkflowStillActive(workflowId)) {
          toastPostActivationWarnings('Workflow deployed', result)
        }
      } finally {
        if (deployActionIdRef.current === actionId) {
          setIsFinalizingDeploy(false)
        }
      }
    } catch (error: unknown) {
      if (deployActionIdRef.current !== actionId) return
      if (!isWorkflowStillActive(workflowId)) return
      logger.error('Error deploying workflow:', { error })
      setDeployError(getUserFacingErrorMessage(error, "Couldn't deploy workflow"))
    } finally {
      releaseDeployAction(workflowId)
      if (deployActionIdRef.current === actionId) {
        setIsFinalizingDeploy(false)
      }
    }
  }

  const handlePromoteToLive = async (version: number) => {
    if (!workflowId) return
    if (activateVersionInFlightRef.current) return

    activateVersionInFlightRef.current = true
    setIsActivatingVersion(true)
    setDeployError(null)

    try {
      const result = await activateVersionMutation.mutateAsync({ workflowId, version })
      if (isWorkflowStillActive(workflowId)) {
        toastPostActivationWarnings(`Promoted v${version} to live`, result)
      }
    } catch (error) {
      if (!isWorkflowStillActive(workflowId)) return
      logger.error('Error promoting version:', { error })
      setDeployError(getUserFacingErrorMessage(error, `Couldn't promote v${version} to live`))
    } finally {
      activateVersionInFlightRef.current = false
      setIsActivatingVersion(false)
    }
  }

  const handleUndeploy = async () => {
    if (!undeployTargetWorkflowId) return
    const targetWorkflowId = undeployTargetWorkflowId
    if (workflowId !== targetWorkflowId || !isWorkflowStillActive(targetWorkflowId)) return

    try {
      const result = await undeployMutation.mutateAsync({ workflowId: targetWorkflowId })
      if (!isWorkflowStillActive(targetWorkflowId)) return
      onOpenChange(false)
      /**
       * Partial cleanup warnings (e.g. external subscription teardown left to
       * background retries) surface as a toast so closing the modal does not
       * silently swallow them.
       */
      if (result.warnings?.length) {
        toast.warning('Workflow undeployed', { description: result.warnings.join(' ') })
      }
    } catch (error: unknown) {
      if (!isWorkflowStillActive(targetWorkflowId)) return
      logger.error('Error undeploying workflow:', { error })
      throw error
    }
  }

  const handleRedeploy = async () => {
    if (!workflowId) return
    if (!tryAcquireDeployAction(workflowId)) return

    const actionId = deployActionIdRef.current + 1
    deployActionIdRef.current = actionId
    setIsFinalizingDeploy(true)
    setDeployError(null)

    try {
      if (!(await deployReadiness.waitUntilReady())) {
        if (!isWorkflowStillActive(workflowId) || deployActionIdRef.current !== actionId) return
        setDeployError(deployReadiness.tooltip)
        return
      }
      if (!isWorkflowStillActive(workflowId) || deployActionIdRef.current !== actionId) return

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
        setDeployError(checkResult.error || "Couldn't validate workflow")
        return
      }

      try {
        const result = await deployMutation.mutateAsync({ workflowId })
        if (result.latestDeploymentAttempt?.status === 'active') {
          await syncDraftAfterDeploy()
        }
        if (isWorkflowStillActive(workflowId)) {
          toastPostActivationWarnings('Workflow redeployed', result)
        }
      } finally {
        if (deployActionIdRef.current === actionId) {
          setIsFinalizingDeploy(false)
        }
      }
    } catch (error: unknown) {
      if (deployActionIdRef.current !== actionId) return
      if (!isWorkflowStillActive(workflowId)) return
      logger.error('Error redeploying workflow:', { error })
      setDeployError(getUserFacingErrorMessage(error, "Couldn't redeploy workflow"))
    } finally {
      releaseDeployAction(workflowId)
      if (deployActionIdRef.current === actionId) {
        setIsFinalizingDeploy(false)
      }
    }
  }

  const handleCloseModal = () => {
    deployActionIdRef.current += 1
    setIsFinalizingDeploy(false)
    if (workflowId) releaseDeployAction(workflowId)
    setActiveTab('general')
    setChatSubmitting(false)
    setChatDisabledReason(EMPTY_CHAT_FORM_REASON)
    setChatSuccess(false)
    setMcpToolSubmitting(false)
    setMcpToolCanSave(false)
    setMcpToolSaveDisabledReason(null)
    setMcpActiveServerId(null)
    setDeployError(null)
    onOpenChange(false)
  }

  const handleChatDeployed = async () => {
    if (!workflowId) return

    invalidateDeploymentQueries(queryClient, workflowId)

    if (chatSuccessTimeoutRef.current) {
      clearTimeout(chatSuccessTimeoutRef.current)
    }
    setChatSuccess(true)
    chatSuccessTimeoutRef.current = setTimeout(() => setChatSuccess(false), 2000)
  }

  const handleRefetchChat = async () => {
    await refetchChatInfo()
  }

  const handleChatDelete = () => {
    const form = document.getElementById('chat-deploy-form') as HTMLFormElement
    if (form) {
      const deleteButton = form.querySelector('[data-delete-trigger]') as HTMLButtonElement
      if (deleteButton) {
        deleteButton.click()
      }
    }
  }

  const isSubmitting = deployMutation.isPending || isFinalizingDeploy
  const isUndeploying = undeployMutation.isPending
  const chatActionLabel = chatSuccess
    ? chatExists
      ? 'Saved'
      : 'Launched'
    : chatSubmitting
      ? chatExists
        ? 'Saving…'
        : 'Launching…'
      : chatExists
        ? 'Save'
        : 'Launch chat'

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) handleCloseModal()
        }}
        srTitle='Workflow deployment'
        aria-describedby={descriptionId}
        size='lg'
        fixedHeight
      >
        <ChipModalHeader onClose={handleCloseModal}>Workflow deployment</ChipModalHeader>

        <p id={descriptionId} className='sr-only'>
          Deploy this workflow as an API, MCP tool or chat
        </p>
        <ChipModalTabs>
          <ChipSwitch
            options={visibleTabs}
            value={activeTab}
            onChange={(value) => {
              if (isDeployModalTab(value)) setActiveTab(value)
            }}
            aria-label='Deployment settings'
          />
        </ChipModalTabs>

        <ChipModalBody flush>
          <ChipModalError className='px-0'>{deployError}</ChipModalError>
          {activeTab === 'general' && (
            <GeneralDeploy
              workflowId={workflowId}
              deployedState={deployedState}
              isLoadingDeployedState={isLoadingDeployedState}
              isAwaitingSnapshot={isAwaitingSnapshot}
              versions={versions}
              versionsLoading={versionsLoading}
              isPromotingVersion={isActivatingVersion || activateVersionMutation.isPending}
              deployReadiness={deployReadiness}
              needsRedeployment={needsRedeployment}
              onPromoteToLive={handlePromoteToLive}
              onLoadDeploymentComplete={handleCloseModal}
            />
          )}
          {activeTab === 'api' && (
            <ApiDeploy
              workflowId={workflowId}
              deploymentInfo={deploymentInfo}
              deployedState={deployedState}
              isLoading={isLoadingDeploymentInfo}
              loadError={deploymentInfoQuery.error ? deploymentInfoQuery : null}
              needsRedeployment={needsRedeployment}
              getInputFormatExample={getInputFormatExample}
              selectedStreamingOutputs={selectedStreamingOutputs}
              onSelectedStreamingOutputsChange={setSelectedStreamingOutputs}
            />
          )}
          {activeTab === 'chat' && (
            <ChatDeploy
              workflowId={workflowId || ''}
              existingChat={existingChat as ExistingChat | null}
              isLoadingChat={isLoadingChat}
              onRefetchChat={handleRefetchChat}
              chatSubmitting={chatSubmitting}
              setChatSubmitting={setChatSubmitting}
              onDisabledReasonChange={setChatDisabledReason}
              onDeploymentComplete={handleCloseModal}
              onDeployed={handleChatDeployed}
              onVersionActivated={() => {}}
            />
          )}
          {activeTab === 'mcp' && workflowId && (
            <McpDeploy
              workflowId={workflowId}
              workflowName={workflowMetadata?.name || 'Workflow'}
              workflowDescription={workflowMetadata?.description}
              isDeployed={isDeployed}
              deployedState={deployedState}
              isLoadingDeployedState={isLoadingDeployedState}
              onSubmittingChange={setMcpToolSubmitting}
              onCanSaveChange={setMcpToolCanSave}
              onSaveDisabledReasonChange={setMcpToolSaveDisabledReason}
              onActiveServerChange={setMcpActiveServerId}
            />
          )}
        </ChipModalBody>

        {activeTab === 'general' && (
          <GeneralFooter
            isDeployed={isDeployed}
            needsRedeployment={needsRedeployment}
            isSubmitting={isSubmitting}
            isUndeploying={isUndeploying}
            deployReadiness={deployReadiness}
            isDeploymentSettling={isDeploymentSettling}
            attemptStatus={deploymentAttemptStatus}
            attemptErrorMessage={attemptErrorMessage}
            onDeploy={onDeploy}
            onRedeploy={handleRedeploy}
            onUndeploy={() => {
              if (workflowId) setUndeployTargetWorkflowId(workflowId)
            }}
          />
        )}
        {activeTab === 'api' && isDeployed && (
          <ChipModalFooter
            onCancel={handleCloseModal}
            hideCancel
            defaultAction='none'
            secondaryActions={[
              {
                label: 'Edit API info',
                onClick: () => setIsApiInfoModalOpen(true),
              },
            ]}
            primaryAction={{
              label: 'New API key',
              onClick: () => setIsCreateKeyModalOpen(true),
              disabled: isApiKeysLoading,
            }}
          />
        )}
        {activeTab === 'chat' && (
          <ChipModalFooter
            onCancel={handleCloseModal}
            hideCancel
            secondaryActions={
              chatExists
                ? [
                    {
                      label: 'Delete',
                      onClick: handleChatDelete,
                      disabled: chatSubmitting,
                      destructiveHover: true,
                    },
                  ]
                : undefined
            }
            primaryAction={{
              label: chatActionLabel,
              type: 'submit',
              form: 'chat-deploy-form',
              disabled: chatSubmitting || chatDisabledReason !== null,
              disabledReason: chatSubmitting ? undefined : (chatDisabledReason ?? undefined),
            }}
          />
        )}
        {activeTab === 'mcp' && isDeployed && !isLoadingMcpServers && !hasMcpServers && (
          <ChipModalFooter
            onCancel={handleCloseModal}
            hideCancel
            primaryAction={{
              label: 'New MCP server',
              onClick: () => setIsCreateMcpServerOpen(true),
            }}
          />
        )}
        {activeTab === 'mcp' && isDeployed && hasMcpServers && (
          <ChipModalFooter
            onCancel={handleCloseModal}
            hideCancel
            secondaryActions={[
              {
                label: 'Manage',
                onClick: () =>
                  navigateToSettings({
                    section: 'workflow-mcp-servers',
                    mcpServerId: mcpActiveServerId ?? undefined,
                  }),
              },
            ]}
            primaryAction={{
              label: mcpToolSubmitting ? 'Saving…' : 'Save',
              type: 'submit',
              form: 'mcp-deploy-form',
              disabled: mcpToolSubmitting || !mcpToolCanSave,
              disabledReason: mcpToolSaveDisabledReason ?? undefined,
            }}
          />
        )}
      </ChipModal>

      <ChipConfirmModal
        open={Boolean(undeployTargetWorkflowId)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setUndeployTargetWorkflowId(null)
        }}
        title='Undeploy workflow'
        text='Its API endpoint is removed and external users lose access'
        confirm={{
          label: 'Undeploy',
          onClick: handleUndeploy,
          pendingLabel: 'Undeploying…',
        }}
      />

      <CreateWorkflowMcpServerModal
        open={isCreateMcpServerOpen}
        onOpenChange={setIsCreateMcpServerOpen}
        workspaceId={workflowWorkspaceId || ''}
      />

      <CreateApiKeyModal
        open={isCreateKeyModalOpen}
        onOpenChange={setIsCreateKeyModalOpen}
        workspaceId={workflowWorkspaceId || ''}
        existingKeyNames={[...apiKeyWorkspaceKeys, ...apiKeyPersonalKeys].map((k) => k.name)}
        allowPersonalApiKeys={allowPersonalApiKeys}
        canManageWorkspaceKeys
        defaultKeyType={defaultKeyType}
        source='deploy_modal'
        fullAccessOnly
      />

      {workflowId && (
        <ApiInfoModal
          open={isApiInfoModalOpen}
          onOpenChange={setIsApiInfoModalOpen}
          workflowId={workflowId}
        />
      )}
    </>
  )
}

type DeploymentAttemptStatus = DeploymentOperationSummary['status']

/**
 * An attempt still in flight or one that failed: the ones {@link StatusBadge} draws, so the footer
 * makes room for the badge exactly when it renders one.
 */
function hasAttemptBadge(
  attemptStatus?: DeploymentAttemptStatus
): attemptStatus is Extract<DeploymentAttemptStatus, 'preparing' | 'activating' | 'failed'> {
  return (
    attemptStatus === 'preparing' || attemptStatus === 'activating' || attemptStatus === 'failed'
  )
}

interface StatusBadgeProps {
  isDeployed: boolean
  attemptStatus?: DeploymentAttemptStatus
  attemptErrorMessage?: string | null
}

/**
 * A deployment attempt still in flight or one that failed. Pending attempts render amber
 * (labelled Retrying once an attempt has recorded a transient error) and failed attempts red,
 * each with what it means for the live version in a tooltip. A settled deployment needs no
 * badge: the versions table marks the live version and the footer offers Update when the
 * draft changed.
 */
function StatusBadge({ isDeployed, attemptStatus, attemptErrorMessage }: StatusBadgeProps) {
  if (!hasAttemptBadge(attemptStatus)) return null

  if (attemptStatus !== 'failed') {
    const isRetrying = Boolean(attemptErrorMessage)
    return (
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <Badge variant='amber' dot className='cursor-default'>
            {isRetrying ? 'Retrying' : 'Pending'}
          </Badge>
        </Tooltip.Trigger>
        <Tooltip.Content className='max-w-80'>
          {isRetrying && <p className='text-caption'>{attemptErrorMessage}</p>}
          <p className='text-caption'>
            {isRetrying
              ? isDeployed
                ? 'Retrying automatically. The current version stays live until this one is ready'
                : 'Retrying automatically. Not live yet'
              : isDeployed
                ? "Preparing new version. The current version stays live until it's ready"
                : 'Setting up triggers and schedules. Not live yet'}
          </p>
        </Tooltip.Content>
      </Tooltip.Root>
    )
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Badge variant='red' dot className='cursor-default'>
          Failed
        </Badge>
      </Tooltip.Trigger>
      <Tooltip.Content className='max-w-80'>
        <p className='text-caption'>{attemptErrorMessage || 'Deployment failed'}</p>
        <p className='text-caption'>
          {isDeployed ? 'The previous version is still live' : 'Not deployed'}
        </p>
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

interface GeneralFooterProps {
  isDeployed?: boolean
  needsRedeployment: boolean
  isSubmitting: boolean
  isUndeploying: boolean
  deployReadiness: DeployReadiness
  isDeploymentSettling: boolean
  attemptStatus?: DeploymentAttemptStatus
  attemptErrorMessage?: string | null
  onDeploy: () => Promise<void>
  onRedeploy: () => Promise<void>
  onUndeploy: () => void
}

function GeneralFooter({
  isDeployed,
  needsRedeployment,
  isSubmitting,
  isUndeploying,
  deployReadiness,
  isDeploymentSettling,
  attemptStatus,
  attemptErrorMessage,
  onDeploy,
  onRedeploy,
  onUndeploy,
}: GeneralFooterProps) {
  const isDeployBlocked =
    deployReadiness.isBlocked || isDeploymentSettling || isSubmitting || isUndeploying
  const blockedMessage =
    deployReadiness.isBlocked && !deployReadiness.isSyncing && !isSubmitting && !isUndeploying
      ? deployReadiness.tooltip
      : null
  // Only when there is one, so a bare Undeploy otherwise leads the footer on the dialog's inset.
  const status =
    hasAttemptBadge(attemptStatus) || blockedMessage ? (
      <div className='flex min-w-0 flex-col gap-1'>
        <StatusBadge
          isDeployed={Boolean(isDeployed)}
          attemptStatus={attemptStatus}
          attemptErrorMessage={attemptErrorMessage}
        />
        {blockedMessage && (
          <OverflowText
            label={blockedMessage}
            className='max-w-75 text-caption text-[var(--text-muted)]'
          />
        )}
      </div>
    ) : undefined
  const deployActionLoading = isSubmitting || isDeploymentSettling
  const deployLoader = deployActionLoading ? <Spinner className='text-current' /> : null

  if (!isDeployed) {
    return (
      <ChipModalFooter
        hideCancel
        leadingContent={status}
        primaryAction={{
          label: 'Deploy',
          onClick: () => void onDeploy(),
          disabled: isDeployBlocked,
          leftAdornment: deployLoader,
        }}
      />
    )
  }

  const hasUpdateAction = needsRedeployment || isDeploymentSettling

  const undeployAction = {
    label: isUndeploying ? 'Undeploying…' : 'Undeploy',
    onClick: onUndeploy,
    disabled: isUndeploying || isSubmitting,
    destructiveHover: true,
  }

  return hasUpdateAction ? (
    <ChipModalFooter
      hideCancel
      leadingContent={status}
      secondaryActions={[undeployAction]}
      primaryAction={{
        label: 'Update',
        onClick: () => void onRedeploy(),
        disabled: isDeployBlocked,
        leftAdornment: deployLoader,
      }}
    />
  ) : (
    <ChipModalFooter
      hideCancel
      defaultAction='none'
      leadingContent={status}
      secondaryActions={[undeployAction]}
    />
  )
}
