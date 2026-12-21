'use client'

import { useCallback, useMemo, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { useShallow } from 'zustand/react/shallow'
import { toast } from '@/lib/toast/sink'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { DirectorySubject } from '@/app/(product)/_components/resource-directory/resource-directory'
import { CANVAS_VIEWPORT_OPTIONS } from '@/app/(product)/_components/workspace/workflows/canvas/workflow-canvas/workflow-canvas-constants'
import { useRegisterGlobalCommands } from '@/app/(product)/_components/workspace/workflows/global-commands/global-commands'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { getMyAccessRequestHref } from '@/app/(product)/_lib/data/requests'
import {
  canDuplicateAny,
  canRunInEditor,
  createCommand,
  createLogger,
  getWorkflowLockToggleIds,
  getWorkspaceUsageLimitAction,
  isWorkflowEffectivelyLocked,
  useAutoLayoutAction,
  useCollaborativeWorkflow,
  useDeleteWorkflowMutation,
  useDeploymentShape,
  useDuplicateWorkflowMutation,
  useExportWorkflows,
  useFolderMap,
  useSession,
  useUpdateWorkflow,
  useUserPermissionsContext,
  useVariablesModalStore,
  useWorkflowExecution,
  useWorkflowMap,
  useWorkflowRegistry,
  useWorkflowStore,
  useWorkspaceHostContextQuery,
  useWorkspaceUsageGate,
} from '@/app/(product)/_lib/data/workflows'
import { useDownloadWorkflowCode } from '@/app/(product)/_lib/data/workflows/code'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { DeployButton } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/deploy-button/deploy-button'

const logger = createLogger('WorkflowHeader')

/** The list's folder parameter, where Back and a deleted workflow return to. */
const FOLDER_PARAM = 'folderId'

/** The Workflows list, or the folder holding a workflow. */
export function workflowListHref(workspaceId: string, folderId?: string) {
  const path = `/workspace/${encodeURIComponent(workspaceId)}/workflows`
  return folderId ? `${path}?${FOLDER_PARAM}=${encodeURIComponent(folderId)}` : path
}

interface WorkflowHeaderProps {
  workspaceId: string
  workflowId: string
}

/**
 * The workflow as the editor's subject row (docs/platform-brief.md L407): its name and description,
 * then the legacy panel header's commands as Platform chrome. The editor's actions (auto layout,
 * Variables, the lock) and the workflow's own commands (rename, duplicate, export, download as
 * code, delete) share its one "…" menu, then Deploy and Run end the row.
 */
export function WorkflowSubject({ workspaceId, workflowId }: WorkflowHeaderProps) {
  const router = useRouter()
  const hrefFor = usePlatformHref()
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const userPermissions = useUserPermissionsContext()
  const workflow = workflows[workflowId]
  const workflowLocked = isWorkflowEffectivelyLocked(workflow ?? null, folders)
  const canMutateWorkflow = userPermissions.canEdit && !workflowLocked
  const isInLockedFolder = Boolean(workflow && !canDuplicateAny([workflow], [], folders))

  const updateWorkflow = useUpdateWorkflow()
  const duplicateWorkflow = useDuplicateWorkflowMutation()
  const deleteWorkflow = useDeleteWorkflowMutation()
  const { isDownloading, downloadWorkflowCode } = useDownloadWorkflowCode()
  const { isExporting, exportWorkflows } = useExportWorkflows(workspaceId)
  const [renaming, setRenaming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const duplicate = useCallback(async () => {
    if (!workflow || !userPermissions.canEdit || duplicateWorkflow.isPending) return
    try {
      const result = await duplicateWorkflow.mutateAsync({
        workspaceId,
        sourceId: workflowId,
        name: `${workflow.name} (Copy)`,
        description: workflow.description,
        folderId: workflow.folderId,
      })
      if (result?.id) {
        router.push(
          hrefFor(
            `/workspace/${encodeURIComponent(workspaceId)}/workflows/${encodeURIComponent(result.id)}`
          )
        )
      }
    } catch (error) {
      logger.error('Error duplicating workflow', { error })
      toast.error(`Failed to duplicate "${workflow.name}"`, {
        description: getErrorMessage(error, 'Try again.'),
      })
    }
  }, [
    workflow,
    userPermissions.canEdit,
    duplicateWorkflow,
    workspaceId,
    workflowId,
    router,
    hrefFor,
  ])

  const commands: MenuAction[] = [
    {
      id: 'rename',
      separatorBefore: true,
      label: 'Rename',
      icon: 'I036',
      disabled: !canMutateWorkflow,
      onSelect: () => setRenaming(true),
    },
    {
      id: 'duplicate',
      label: 'Duplicate workflow',
      icon: 'I006',
      disabled: !userPermissions.canEdit || duplicateWorkflow.isPending || isInLockedFolder,
      disabledReason: isInLockedFolder ? 'Unlock the containing folder to duplicate' : undefined,
      onSelect: () => void duplicate(),
    },
    {
      id: 'export',
      label: 'Export workflow',
      icon: 'I049',
      disabled: !userPermissions.canEdit || !workflow || isExporting,
      onSelect: () => void exportWorkflows([workflowId], []),
    },
    {
      id: 'download-code',
      label: 'Download as code',
      icon: 'I075',
      disabled: !workflow || isDownloading,
      onSelect: () => {
        if (workflow) void downloadWorkflowCode({ id: workflowId, name: workflow.name })
      },
    },
    {
      id: 'delete',
      label: 'Delete workflow',
      icon: 'I061',
      separatorBefore: true,
      destructive: true,
      disabled: !canMutateWorkflow || Object.keys(workflows).length <= 1,
      onSelect: () => setConfirmingDelete(true),
    },
  ]

  return (
    <>
      {workflow && (
        <DirectorySubject
          leading={<Icon name='I118' />}
          title={workflow.name}
          detail={workflow.description || undefined}
          actions={
            <WorkflowActions
              workspaceId={workspaceId}
              workflowId={workflowId}
              commands={commands}
            />
          }
        />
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

interface WorkflowActionsProps extends WorkflowHeaderProps {
  /** The workflow's own commands, after the editor's actions in the one "…" menu. */
  commands: readonly MenuAction[]
}

/**
 * The legacy Run button and more menu: auto-layout, Variables and the workflow lock with the
 * workflow's commands, Deploy, then Run (Mod+Enter) or Stop, gated by the workspace's usage limit
 * as in legacy.
 */
function WorkflowActions({ workspaceId, workflowId, commands }: WorkflowActionsProps) {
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
  const { data: workflows = {} } = useWorkflowMap(workspaceId)
  const { data: folders = {} } = useFolderMap(workspaceId)
  const workflowLocked = isWorkflowEffectivelyLocked(workflows[workflowId] ?? null, folders)
  const canMutateWorkflow = userPermissions.canEdit && !workflowLocked
  const activeWorkflowId = useWorkflowRegistry((state) => state.activeWorkflowId)
  const { hasBlocks, allBlocksLocked } = useWorkflowStore(
    useShallow((state) => {
      const blocks = Object.values(state.blocks)
      return {
        hasBlocks: blocks.length > 0,
        allBlocksLocked: blocks.length > 0 && blocks.every((block) => block.locked),
      }
    })
  )
  const { collaborativeBatchToggleLocked } = useCollaborativeWorkflow()
  const { isOpen: variablesOpen, setIsOpen: setVariablesOpen } = useVariablesModalStore(
    useShallow((state) => ({ isOpen: state.isOpen, setIsOpen: state.setIsOpen }))
  )
  const { handleRunWorkflow, handleCancelExecution, isExecuting } = useWorkflowExecution()
  const canRun = canRunInEditor(userPermissions)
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

  const autoLayout = useAutoLayoutAction({
    workflowId: activeWorkflowId,
    canMutate: canMutateWorkflow,
    isExecuting,
    viewport: CANVAS_VIEWPORT_OPTIONS,
  })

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
    createCommand({ id: 'auto-layout', handler: () => void autoLayout.run() }),
  ])

  const toggleLock = useCallback(() => {
    const blocks = useWorkflowStore.getState().blocks
    const allLocked = Object.values(blocks).every((block) => block.locked)
    const ids = getWorkflowLockToggleIds(blocks, !allLocked)
    if (ids.length > 0) collaborativeBatchToggleLocked(ids)
  }, [collaborativeBatchToggleLocked])

  const menu = useMemo<MenuAction[]>(
    () => [
      {
        id: 'auto-layout',
        label: 'Auto layout',
        icon: 'I118',
        disabled: autoLayout.disabled,
        disabledReason: autoLayout.disabledReason,
        onSelect: () => void autoLayout.run(),
      },
      {
        id: 'variables',
        label: variablesOpen ? 'Close variables' : 'Open variables',
        icon: 'I050',
        onSelect: () => setVariablesOpen(!variablesOpen),
      },
      ...(userPermissions.canAdmin
        ? [
            {
              id: 'lock',
              label: allBlocksLocked ? 'Unlock workflow' : 'Lock workflow',
              icon: 'lock' as const,
              disabled: !hasBlocks || workflowLocked,
              disabledReason: workflowLocked
                ? 'Unlock this workflow from its notification or folder menu'
                : undefined,
              onSelect: toggleLock,
            },
          ]
        : []),
    ],
    [
      autoLayout,
      variablesOpen,
      setVariablesOpen,
      userPermissions.canAdmin,
      allBlocksLocked,
      hasBlocks,
      workflowLocked,
      toggleLock,
    ]
  )

  return (
    <>
      <Menu
        label='Workflow options'
        icon='I108'
        triggerSize='default'
        align='end'
        actions={[...menu, ...commands]}
      />
      <DeployButton workspaceId={workspaceId} workflowId={workflowId} />
      <Button
        iconLeft={isExecuting ? 'I035' : undefined}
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
