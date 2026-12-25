'use client'

import { useCallback, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { useRouter } from 'next/navigation'
import { useShallow } from 'zustand/react/shallow'
import { toast } from '@/lib/toast/sink'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { recordTrail } from '@/app/(product)/_components/workspace/resource-table/list-menus'
import { useRegisterGlobalCommands } from '@/app/(product)/_components/workspace/workflows/global-commands/global-commands'
import { LAST_WORKFLOW_REASON } from '@/app/(product)/_components/workspace/workflows/workflows-route/operations'
import { RecordButton } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { getMyAccessRequestHref } from '@/app/(product)/_lib/data/requests'
import {
  canRunInEditor,
  createCommand,
  getWorkflowLockToggleIds,
  getWorkspaceUsageLimitAction,
  isWorkflowEffectivelyLocked,
  useCollaborativeWorkflow,
  useDeleteWorkflowMutation,
  useDeploymentShape,
  useFolderMap,
  useSession,
  useUpdateWorkflow,
  useUserPermissionsContext,
  useWorkflowExecution,
  useWorkflowMap,
  useWorkflowRegistry,
  useWorkflowStore,
  useWorkspaceHostContextQuery,
  useWorkspaceUsageGate,
} from '@/app/(product)/_lib/data/workflows'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { DeployButton } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/deploy-button/deploy-button'

/** The list's folder parameter, where the trail and a deleted workflow return to. */
const FOLDER_PARAM = 'folderId'

/** The Workflows list, or the folder holding a workflow. */
function workflowListHref(workspaceId: string, folderId?: string) {
  const path = `/workspace/${encodeURIComponent(workspaceId)}/workflows`
  return folderId ? `${path}?${FOLDER_PARAM}=${encodeURIComponent(folderId)}` : path
}

interface WorkflowHeaderProps {
  workspaceId: string
  workflowId: string
}

/** Where the open workflow sits: Workflows, its folders, then the workflow. */
export function WorkflowTrail({ workspaceId, workflowId }: WorkflowHeaderProps) {
  const hrefFor = usePlatformHref()
  const { data: workflows } = useWorkflowMap(workspaceId)
  const folders = useFolderMap(workspaceId)
  const workflow = workflows?.[workflowId]
  return (
    <Breadcrumbs
      label='Location'
      items={recordTrail({
        rootLabel: 'Workflows',
        record: workflow && {
          id: workflowId,
          label: workflow.name,
          folderId: workflow.folderId,
        },
        folders,
        hrefFor: (folderId) => hrefFor(workflowListHref(workspaceId, folderId ?? undefined)),
      })}
    />
  )
}

/** The commands on the workflow itself, for whoever can edit it: Delete, Rename, an admin's Lock. */
export function WorkflowCommands({ workspaceId, workflowId }: WorkflowHeaderProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const userPermissions = useUserPermissionsContext()
  const workflow = workflows[workflowId]
  const workflowLocked = isWorkflowEffectivelyLocked(workflow ?? null, folders)
  const lockedReason = workflowLocked ? 'Unlock the workflow first' : undefined
  const isLast = Object.keys(workflows).length <= 1

  const updateWorkflow = useUpdateWorkflow()
  const deleteWorkflow = useDeleteWorkflowMutation()
  const { collaborativeBatchToggleLocked } = useCollaborativeWorkflow()
  const loaded = useWorkflowLoaded(workflowId)
  const { hasBlocks, allBlocksLocked } = useWorkflowStore(
    useShallow((state) => {
      const blocks = Object.values(state.blocks)
      return {
        hasBlocks: blocks.length > 0,
        allBlocksLocked: blocks.length > 0 && blocks.every((block) => block.locked),
      }
    })
  )
  const [renaming, setRenaming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const toggleLock = () => {
    const blocks = useWorkflowStore.getState().blocks
    const allLocked = Object.values(blocks).every((block) => block.locked)
    const ids = getWorkflowLockToggleIds(blocks, !allLocked)
    if (ids.length > 0) collaborativeBatchToggleLocked(ids)
  }

  return (
    <>
      {workflow && userPermissions.canEdit && (
        <>
          <RecordButton
            label='Delete'
            icon='trash'
            destructive
            disabled={workflowLocked || isLast}
            disabledReason={lockedReason ?? (isLast ? LAST_WORKFLOW_REASON : undefined)}
            onClick={() => setConfirmingDelete(true)}
          />
          <RecordButton
            label='Rename'
            icon='I036'
            disabled={workflowLocked}
            disabledReason={lockedReason}
            onClick={() => setRenaming(true)}
          />
          {userPermissions.canAdmin && (
            <RecordButton
              label={allBlocksLocked ? 'Unlock' : 'Lock'}
              icon={allBlocksLocked ? 'unlock' : 'lock'}
              disabled={!loaded || !hasBlocks || workflowLocked}
              disabledReason={
                workflowLocked
                  ? 'Unlock this workflow from its notification or folder menu'
                  : undefined
              }
              onClick={toggleLock}
            />
          )}
        </>
      )}
      <RenameDialog
        target={renaming && workflow ? { id: workflowId, name: workflow.name } : null}
        noun='workflow'
        onClose={() => setRenaming(false)}
        onRename={(id, name) =>
          updateWorkflow.mutateAsync({ workspaceId, workflowId: id, metadata: { name } })
        }
      />
      <AlertDialog
        target={confirmingDelete}
        onClose={() => setConfirmingDelete(false)}
        title={workflow?.name ? `Delete ${workflow.name}` : 'Delete workflow'}
        description='Its API, chat, schedules, and triggers stop working. Restore it from Recently deleted in Settings, then redeploy'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async () => {
          await deleteWorkflow.mutateAsync({ workspaceId, workflowId })
          router.push(hrefFor(workflowListHref(workspaceId, workflow?.folderId ?? undefined)))
        }}
      />
    </>
  )
}

/** The open workflow's store, which holds the one before it until this one loads. */
function useWorkflowLoaded(workflowId: string) {
  return useWorkflowRegistry(
    (state) => state.activeWorkflowId === workflowId && state.hydration.phase === 'ready'
  )
}

/**
 * What runs the workflow, at the end of the same line: Deploy, then Run (Mod+Enter) or Stop, gated by
 * the workspace's usage limit as in legacy.
 */
export function WorkflowRunControls({ workspaceId, workflowId }: WorkflowHeaderProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { billingEnabled } = useDeploymentShape()
  const { data: session } = useSession()
  const { data: hostContext } = useWorkspaceHostContextQuery(workspaceId)
  const { data: usageGate, isLoading: isUsageGateLoading } = useWorkspaceUsageGate(
    billingEnabled ? workspaceId : undefined
  )
  const usageExceeded = usageGate?.isExceeded ?? false
  const [requestingLimit, setRequestingLimit] = useState(false)

  const userPermissions = useUserPermissionsContext()
  const loaded = useWorkflowLoaded(workflowId)
  const { handleRunWorkflow, handleCancelExecution, isExecuting } = useWorkflowExecution()
  const canRun = loaded && canRunInEditor(userPermissions)
  const runDisabled = !canRun || (!isExecuting && isUsageGateLoading)

  const run = useCallback(async () => {
    if (isUsageGateLoading) return
    if (usageExceeded) {
      if (usageGate?.scope === 'member') {
        setRequestingLimit(true)
        return
      }
      if (!hostContext) return
      const action = getWorkspaceUsageLimitAction(hostContext, session?.user?.id, {
        message: usageGate?.message ?? null,
        scope: usageGate?.scope ?? null,
      })
      if (action.type === 'manage-billing')
        router.push(hrefFor(surfaceHref(scope, '/settings/billing')))
      else toast.error(action.message)
      return
    }
    await handleRunWorkflow()
  }, [
    isUsageGateLoading,
    usageExceeded,
    usageGate,
    hostContext,
    session?.user?.id,
    router,
    hrefFor,
    handleRunWorkflow,
  ])

  useRegisterGlobalCommands(() => [
    createCommand({
      id: 'run-workflow',
      handler: () => {
        if (!canRun) return
        if (isExecuting) void handleCancelExecution()
        else void run()
      },
      overrides: { allowInEditable: false },
    }),
  ])

  return (
    <>
      <DeployButton workspaceId={workspaceId} workflowId={workflowId} />
      <Button
        iconLeft={isExecuting ? 'I035' : 'play'}
        disabled={runDisabled}
        onClick={() => void (isExecuting ? handleCancelExecution() : run())}
      >
        {isExecuting ? 'Stop' : 'Run'}
      </Button>
      {requestingLimit && (
        <RequestAccessModal
          scope={{ kind: 'workspace', workspaceId }}
          target={{ kind: 'usage_limit', id: 'member' }}
          label='Credit limit'
          onViewRequest={(requestId) =>
            router.push(
              hrefFor(getMyAccessRequestHref({ kind: 'workspace', workspaceId }, requestId))
            )
          }
          onClose={() => setRequestingLimit(false)}
        />
      )}
    </>
  )
}
