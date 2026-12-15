'use client'

import { type ComponentProps, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Dialog } from '@sim/emcn/dialog'
import { EmptyState } from '@sim/emcn/empty-state'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { Tabs } from '@sim/emcn/tabs'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from '@/lib/toast/sink'
import { CreateApiKeyModal } from '@/app/(product)/_components/workspace/create-api-key-modal/create-api-key-modal'
import { CreateMcpServerModal } from '@/app/(product)/_components/workspace/create-mcp-server-modal/create-mcp-server-modal'
import {
  type ComparePair,
  type DeployOutcome,
  type DeploymentViewState,
  type DeployReadiness,
  formatVersionLabel,
  invalidateDeploymentQueries,
  resolveComparePair,
  useActivateDeploymentVersion,
  useApiKeys,
  useChatDeploymentInfo,
  useDeploymentInfo,
  useDeploymentVersions,
  useRevertToVersion,
  useSettingsNavigation,
  useUndeployWorkflow,
  useWorkspaceSettings,
} from '@/app/(product)/_lib/data/workflow-deploy'
import {
  createLogger,
  usePermissionConfig,
  useUserPermissionsContext,
  useWorkflowMap,
  useWorkflowRegistry,
} from '@/app/(product)/_lib/data/workflows'
import { ApiInfoModal } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/api-tab/api-info-modal'
import { ApiTab } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/api-tab/api-tab'
import { ChatTab } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/chat-tab/chat-tab'
import { useChatDeploy } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/chat-tab/use-chat-deploy'
import { CompareVersions } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/compare-versions/compare-versions'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/deploy-modal/deploy-modal.module.css'
import { DeployStatus } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/deploy-modal/deploy-status'
import { McpTab } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/mcp-tab/mcp-tab'
import { useMcpTool } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/mcp-tab/use-mcp-tool'
import { VersionDescription } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/version-description/version-description'
import { Versions } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/versions/versions'

const logger = createLogger('DeployModal')

/** The dialog's tabs, in legacy order. */
export type DeployTab = 'general' | 'api' | 'mcp' | 'chat'

const DEPLOY_TABS: readonly DeployTab[] = ['general', 'api', 'mcp', 'chat']

/** Whether a tab control's value names one of the dialog's tabs. */
function isDeployTab(value: unknown): value is DeployTab {
  return DEPLOY_TABS.some((tab) => tab === value)
}

type FooterStartAction = ComponentProps<typeof Dialog>['footerStartAction']

interface DeployModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tab: DeployTab
  onTabChange: (tab: DeployTab) => void
  workspaceId: string
  workflowId: string | null
  /** The one derived deployment verdict, shared with the Deploy button. */
  deployment: DeploymentViewState
  deployReadiness: DeployReadiness
  /** The Deploy button's deploy, so both share one lock and one in-flight state. */
  deploy: (options: { redeploy: boolean }) => Promise<DeployOutcome>
  isDeploying: boolean
}

/**
 * The deployment dialog: General (deploy, update, undeploy and the versions), API, MCP and Chat,
 * each with its own footer actions. It mounts only while open, so closing resets every draft; a
 * deploy in flight still settles, holding the deploy lock until it does.
 */
export function DeployModal(props: DeployModalProps) {
  if (!props.open || !props.workflowId) return null
  return (
    <DeployDialog
      open
      onOpenChange={props.onOpenChange}
      tab={props.tab}
      onTabChange={props.onTabChange}
      workspaceId={props.workspaceId}
      workflowId={props.workflowId}
      deployment={props.deployment}
      deployReadiness={props.deployReadiness}
      deploy={props.deploy}
      isDeploying={props.isDeploying}
    />
  )
}

interface VersionTarget {
  workflowId: string
  version: number
}

function DeployDialog({
  onOpenChange,
  tab,
  onTabChange,
  workspaceId,
  workflowId,
  deployment,
  deployReadiness,
  deploy: runDeploy,
  isDeploying,
}: DeployModalProps & { workflowId: string }) {
  const { status, isDeployed, deployedState, isAwaitingSnapshot, isSettling } = deployment
  const needsRedeployment = status === 'changed'
  const queryClient = useQueryClient()
  const { navigateToSettings } = useSettingsNavigation()
  const userPermissions = useUserPermissionsContext()
  const { isCapabilityAllowed, isPublicApiDisabled } = usePermissionConfig()
  const { data: workflowMap = {} } = useWorkflowMap(workspaceId)
  const workflow = workflowMap[workflowId]

  const [deployError, setDeployError] = useState<string | null>(null)
  const [isActivatingVersion, setIsActivatingVersion] = useState(false)
  const [undeploying, setUndeploying] = useState(false)
  const [describing, setDescribing] = useState<number | null>(null)
  const [comparing, setComparing] = useState<ComparePair | null>(null)
  const [loadTarget, setLoadTarget] = useState<VersionTarget | null>(null)
  const [promoteTarget, setPromoteTarget] = useState<VersionTarget | null>(null)
  const [creatingKey, setCreatingKey] = useState(false)
  const [editingApiInfo, setEditingApiInfo] = useState(false)
  const [creatingServer, setCreatingServer] = useState(false)
  const [streamingOutputs, setStreamingOutputs] = useState<string[]>([])
  const activateInFlight = useRef(false)

  const visibleTabs: { id: DeployTab; label: string }[] = [
    { id: 'general', label: 'General' },
    ...(isCapabilityAllowed('deploy.api') ? [{ id: 'api' as const, label: 'API' }] : []),
    ...(isCapabilityAllowed('deploy.mcp') ? [{ id: 'mcp' as const, label: 'MCP' }] : []),
    ...(isCapabilityAllowed('deploy.chat') ? [{ id: 'chat' as const, label: 'Chat' }] : []),
  ]
  const current: DeployTab = visibleTabs.some((entry) => entry.id === tab) ? tab : 'general'

  const { data: apiKeys, isLoading: isLoadingKeys } = useApiKeys(workspaceId, 'combined')
  const { data: workspaceSettings, isLoading: isLoadingSettings } =
    useWorkspaceSettings(workspaceId)
  const allowPersonalApiKeys = workspaceSettings?.settings?.workspace?.allowPersonalApiKeys ?? true
  const canManageWorkspaceKeys = userPermissions.canAdmin
  const createKeyDisabled =
    isLoadingKeys || isLoadingSettings || (!allowPersonalApiKeys && !canManageWorkspaceKeys)

  const deploymentInfoQuery = useDeploymentInfo(workflowId)
  const { data: deploymentInfo, isLoading: isLoadingDeploymentInfo } = deploymentInfoQuery
  const versionsQuery = useDeploymentVersions(workflowId)
  const versionsData = versionsQuery.data
  const versions = versionsData?.versions ?? []
  const chatInfo = useChatDeploymentInfo(workflowId)

  const undeployMutation = useUndeployWorkflow()
  const activateMutation = useActivateDeploymentVersion()
  const revertMutation = useRevertToVersion()

  const attemptStatus = deploymentInfo?.latestDeploymentAttempt?.status
  const attemptError =
    deploymentInfo?.latestDeploymentAttempt?.error?.message ??
    (attemptStatus === 'failed' ? 'Deployment failed' : null)

  const isStillActive = (id: string) => useWorkflowRegistry.getState().activeWorkflowId === id

  const chat = useChatDeploy({
    workflowId,
    existingChat: chatInfo.existingChat ?? null,
    isLoadingChat: chatInfo.isLoading,
    refetchChat: chatInfo.refetch,
    onDeployed: () => void invalidateDeploymentQueries(queryClient, workflowId),
    onDeleted: () => onOpenChange(false),
  })
  const mcpTool = useMcpTool({
    workspaceId,
    workflowId,
    workflowName: workflow?.name || 'Workflow',
    workflowDescription: workflow?.description,
    deployedState,
    isLoadingDeployedState: isAwaitingSnapshot,
  })

  /** Post-activation warnings ride an `active` attempt, so the Live state alone would hide them. */
  const toastWarnings = (
    title: string,
    result: { latestDeploymentAttempt?: { status: string } | null; warnings?: string[] }
  ) => {
    if (result.latestDeploymentAttempt?.status !== 'active' || !result.warnings?.length) return
    toast.warning(title, { description: result.warnings.join(' ') })
  }

  /** Deploys or updates the deployment; a failure stays in the dialog. */
  const deploy = async (redeploy: boolean) => {
    setDeployError(null)
    const outcome = await runDeploy({ redeploy })
    if (!outcome.ok && outcome.error) setDeployError(outcome.error)
  }

  const promote = async (version: number) => {
    if (activateInFlight.current) return
    activateInFlight.current = true
    setIsActivatingVersion(true)
    setDeployError(null)
    try {
      const result = await activateMutation.mutateAsync({ workflowId, version })
      if (isStillActive(workflowId)) toastWarnings(`Promoted v${version} to live`, result)
    } catch (error) {
      if (!isStillActive(workflowId)) return
      logger.error('Error promoting version', { error })
      setDeployError(toError(error).message || `Failed to promote v${version} to live`)
    } finally {
      activateInFlight.current = false
      setIsActivatingVersion(false)
    }
  }

  const loadDeployment = async (target: VersionTarget) => {
    if (!(await deployReadiness.waitUntilReady())) {
      if (isStillActive(target.workflowId)) setDeployError(deployReadiness.tooltip)
      return
    }
    if (!isStillActive(target.workflowId)) return
    await revertMutation.mutateAsync({ workflowId: target.workflowId, version: target.version })
    onOpenChange(false)
  }

  const undeploy = async () => {
    if (!isStillActive(workflowId)) return
    try {
      const result = await undeployMutation.mutateAsync({ workflowId })
      if (!isStillActive(workflowId)) return
      onOpenChange(false)
      // Teardown left to background retries surfaces here, so closing the dialog hides nothing.
      if (result.warnings?.length)
        toast.warning('Workflow undeployed', { description: result.warnings.join(' ') })
    } catch (error) {
      logger.error('Error undeploying workflow', { error })
      throw new Error(`Failed to undeploy workflow: ${toError(error).message}`)
    }
  }

  const versionLabel = (version: number) => {
    const entry = versions.find((candidate) => candidate.version === version)
    return entry ? formatVersionLabel(entry.version, entry.name) : `v${version}`
  }

  const isSubmitting = isDeploying
  const isUndeploying = undeployMutation.isPending
  const deployBlocked = deployReadiness.isBlocked || isSettling || isSubmitting || isUndeploying
  const blockedMessage =
    deployReadiness.isBlocked && !deployReadiness.isSyncing && !isSubmitting && !isUndeploying
      ? deployReadiness.tooltip
      : null
  const undeployAction: FooterStartAction = {
    label: isUndeploying ? 'Undeploying…' : 'Undeploy',
    variant: 'destructive',
    disabled: isUndeploying || isSubmitting,
    onClick: () => setUndeploying(true),
  }

  const footer = ((): {
    confirmLabel?: string
    confirmDisabled?: boolean
    start?: FooterStartAction
    onConfirm?: () => unknown
  } => {
    switch (current) {
      case 'general':
        if (!isDeployed)
          return {
            confirmLabel: isSubmitting ? 'Deploying…' : 'Deploy',
            confirmDisabled: deployBlocked,
            onConfirm: async () => {
              await deploy(false)
              return false
            },
          }
        if (needsRedeployment || isSettling)
          return {
            confirmLabel: isSubmitting ? 'Updating…' : 'Update',
            confirmDisabled: deployBlocked,
            start: undeployAction,
            onConfirm: async () => {
              await deploy(true)
              return false
            },
          }
        return { start: undeployAction }
      case 'api':
        return {
          confirmLabel: 'Generate API key',
          confirmDisabled: createKeyDisabled,
          start: {
            label: 'Edit API info',
            variant: 'default',
            onClick: () => setEditingApiInfo(true),
          },
          onConfirm: () => {
            setCreatingKey(true)
            return false
          },
        }
      case 'chat':
        if (chatInfo.isLoading || chatInfo.isError) return {}
        return {
          confirmLabel: chat.actionLabel,
          confirmDisabled: chat.submitting || !chat.isValid,
          start: chat.chatExists
            ? {
                label: 'Delete',
                variant: 'destructive',
                disabled: chat.submitting,
                onClick: () => chat.setConfirmingDelete(true),
              }
            : undefined,
          onConfirm: () => {
            void chat.submit()
            return false
          },
        }
      case 'mcp':
        if (!isDeployed || mcpTool.loadError || mcpTool.servers.length === 0) return {}
        return {
          confirmLabel: mcpTool.submitting ? 'Saving…' : 'Save tool',
          confirmDisabled: mcpTool.submitting || !mcpTool.canSave,
          start: {
            label: 'Manage',
            variant: 'default',
            onClick: () =>
              navigateToSettings({
                section: 'workflow-mcp-servers',
                mcpServerId: mcpTool.activeServerId ?? undefined,
              }),
          },
          onConfirm: async () => {
            await mcpTool.save()
            return false
          },
        }
    }
  })()

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) onOpenChange(false)
        }}
        title='Workflow deployment'
        cancelLabel='Close'
        confirmLabel={footer.confirmLabel}
        confirmDisabled={footer.confirmDisabled}
        footerStartAction={footer.start}
        onConfirm={footer.onConfirm}
        submitOnEnter={current === 'chat' || current === 'mcp'}
      >
        <DeployStatus
          isDeployed={isDeployed}
          attemptStatus={attemptStatus}
          attemptError={attemptError}
        />
        <Tabs
          label='Deployment settings'
          current={current}
          onSelect={(next) => {
            if (isDeployTab(next)) onTabChange(next)
          }}
          items={visibleTabs.map((entry) => ({
            id: entry.id,
            label: entry.label,
            content: (
              <div className={styles.pane}>
                {entry.id === 'general' && (
                  <>
                    {deployError && <InlineNotice intent='danger' message={deployError} />}
                    {blockedMessage && <InlineNotice intent='warning' message={blockedMessage} />}
                    {versions.length > 0 ? (
                      <Versions
                        workflowId={workflowId}
                        versions={versions}
                        isPromotingVersion={isActivatingVersion || activateMutation.isPending}
                        onDescribe={setDescribing}
                        onCompare={(version) => setComparing(resolveComparePair(version, versions))}
                        onPromote={(version) => setPromoteTarget({ workflowId, version })}
                        onLoad={(version) => setLoadTarget({ workflowId, version })}
                      />
                    ) : versionsData ? (
                      <EmptyState title='No deployments yet' />
                    ) : (
                      versionsQuery.isError && (
                        <FailureNotice
                          message={getErrorMessage(versionsQuery.error, 'Failed to load versions')}
                          retrying={versionsQuery.isFetching}
                          onRetry={() => void versionsQuery.refetch()}
                        />
                      )
                    )}
                  </>
                )}
                {entry.id === 'api' && deploymentInfoQuery.isError && !deploymentInfo && (
                  <FailureNotice
                    message={getErrorMessage(
                      deploymentInfoQuery.error,
                      'Failed to load deployment status'
                    )}
                    retrying={deploymentInfoQuery.isFetching}
                    onRetry={() => void deploymentInfoQuery.refetch()}
                  />
                )}
                {entry.id === 'api' && (deploymentInfo || !deploymentInfoQuery.isError) && (
                  <ApiTab
                    workflowId={workflowId}
                    isDeployed={Boolean(deploymentInfo?.isDeployed)}
                    isLoading={isLoadingDeploymentInfo}
                    isPublicApi={isPublicApiDisabled ? false : Boolean(deploymentInfo?.isPublicApi)}
                    selectedOutputs={streamingOutputs}
                    onSelectedOutputsChange={setStreamingOutputs}
                  />
                )}
                {entry.id === 'mcp' && (
                  <McpTab
                    isDeployed={isDeployed}
                    isLoadingDeployedState={isAwaitingSnapshot}
                    hasDeployedState={deployedState !== null}
                    tool={mcpTool}
                    onCreateServer={() => setCreatingServer(true)}
                  />
                )}
                {entry.id === 'chat' && chatInfo.isError && (
                  <FailureNotice
                    message={getErrorMessage(chatInfo.error, 'Failed to load the chat')}
                    onRetry={() => void chatInfo.refetch()}
                  />
                )}
                {entry.id === 'chat' && !chatInfo.isLoading && !chatInfo.isError && (
                  <ChatTab
                    workflowId={workflowId}
                    chat={chat}
                    canRevealPassword={userPermissions.canAdmin}
                  />
                )}
              </div>
            ),
          }))}
        />
      </Dialog>

      <AlertDialog
        target={undeploying}
        onClose={() => setUndeploying(false)}
        title='Undeploy workflow'
        description='This removes the API endpoint and makes it unavailable to external users.'
        confirmLabel='Undeploy'
        pendingLabel='Undeploying…'
        onConfirm={undeploy}
      />
      <AlertDialog
        target={loadTarget}
        onClose={() => setLoadTarget(null)}
        title='Load deployment'
        description={(target) =>
          `Load ${versionLabel(target.version)}? This replaces your current workflow with the deployed version.`
        }
        confirmLabel='Load deployment'
        pendingLabel='Loading…'
        onConfirm={loadDeployment}
      />
      <AlertDialog
        target={promoteTarget}
        onClose={() => setPromoteTarget(null)}
        title='Promote to live'
        description={(target) =>
          `Promote ${versionLabel(target.version)} to live? It becomes the active deployment and serves all API requests.`
        }
        confirmLabel='Promote to live'
        pendingLabel='Promoting…'
        safe
        onConfirm={(target) => {
          if (!isStillActive(target.workflowId)) return
          return promote(target.version)
        }}
      />
      <AlertDialog
        target={chat.confirmingPassword}
        onClose={() => chat.setConfirmingPassword(false)}
        title='Change chat password'
        description='Anyone opening the chat needs the new password.'
        confirmLabel='Change password'
        pendingLabel='Updating…'
        safe
        onConfirm={() => chat.submit(true)}
      />
      <AlertDialog
        target={chat.confirmingDelete}
        onClose={() => chat.setConfirmingDelete(false)}
        title='Delete chat'
        description={`This removes the chat at ${chat.liveUrl ?? 'its URL'} and makes it unavailable to everyone. This cannot be undone.`}
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={chat.remove}
      />
      {describing !== null && (
        <VersionDescription
          key={describing}
          workflowId={workflowId}
          version={describing}
          versionLabel={versionLabel(describing)}
          currentDescription={versions.find((entry) => entry.version === describing)?.description}
          onClose={() => setDescribing(null)}
        />
      )}
      {comparing && (
        <CompareVersions
          key={JSON.stringify(comparing)}
          workflowId={workflowId}
          versions={versions}
          initial={comparing}
          onClose={() => setComparing(null)}
        />
      )}
      {creatingKey && (
        <CreateApiKeyModal
          workspaceId={workspaceId}
          existingKeyNames={[
            ...(apiKeys?.workspaceKeys ?? []),
            ...(apiKeys?.personalKeys ?? []),
          ].map((key) => key.name)}
          allowPersonalApiKeys={allowPersonalApiKeys}
          canManageWorkspaceKeys={canManageWorkspaceKeys}
          defaultKeyType={allowPersonalApiKeys ? 'personal' : 'workspace'}
          fullAccessOnly
          onClose={() => setCreatingKey(false)}
        />
      )}
      {editingApiInfo && (
        <ApiInfoModal
          workspaceId={workspaceId}
          workflowId={workflowId}
          onClose={() => setEditingApiInfo(false)}
        />
      )}
      {creatingServer && (
        <CreateMcpServerModal
          workspaceId={workspaceId}
          canChangeVisibility={userPermissions.canAdmin}
          onClose={() => setCreatingServer(false)}
        />
      )}
    </>
  )
}
