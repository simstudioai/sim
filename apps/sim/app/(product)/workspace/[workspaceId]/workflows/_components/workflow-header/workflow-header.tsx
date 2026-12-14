'use client'

import { useCallback, useMemo, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { type BreadcrumbItem, Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { getErrorMessage } from '@sim/utils/errors'
import { useRouter } from 'next/navigation'
import { useShallow } from 'zustand/react/shallow'
import { toast } from '@/lib/toast/sink'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { RequestAccessModal } from '@/app/(product)/_components/request-access-modal/request-access-modal'
import { CANVAS_VIEWPORT_OPTIONS } from '@/app/(product)/_components/workspace/workflows/canvas/workflow-canvas/workflow-canvas-constants'
import { useRegisterGlobalCommands } from '@/app/(product)/_components/workspace/workflows/global-commands/global-commands'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { getMyAccessRequestHref } from '@/app/(product)/_lib/data/requests'
import {
  canDuplicateAny,
  createCommand,
  createLogger,
  getWorkflowLockToggleIds,
  getWorkflowWithValues,
  getWorkspaceUsageLimitAction,
  isWorkflowEffectivelyLocked,
  loadImportExport,
  useAutoLayout,
  useCollaborativeWorkflow,
  useDeleteWorkflowMutation,
  useDeploymentShape,
  useDuplicateWorkflowMutation,
  useFolderMap,
  useSession,
  useUpdateWorkflow,
  useUserPermissionsContext,
  useVariablesModalStore,
  useVariablesStore,
  useWorkflowExecution,
  useWorkflowMap,
  useWorkflowRegistry,
  useWorkflowStore,
  useWorkspaceHostContextQuery,
  useWorkspaceUsageGate,
} from '@/app/(product)/_lib/data/workflows'
import { useDownloadWorkflowCode } from '@/app/(product)/_lib/data/workflows/code'
import { folderChain } from '@/app/(product)/_lib/folder-chain'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { DeployButton } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/deploy/deploy-button/deploy-button'

const logger = createLogger('WorkflowHeader')

/** The list's folder parameter, which the breadcrumbs use for each ancestor folder. */
const FOLDER_PARAM = 'folderId'

function listHref(workspaceId: string, folderId?: string) {
  const path = `/workspace/${encodeURIComponent(workspaceId)}/workflows`
  return folderId ? `${path}?${FOLDER_PARAM}=${encodeURIComponent(folderId)}` : path
}

interface WorkflowHeaderProps {
  workspaceId: string
  workflowId: string
}

/**
 * The legacy panel header's workflow commands, as Platform chrome: the workflow's own commands
 * (rename, duplicate, export, download as code, delete) on its crumb, beneath Workflows and its
 * folders.
 */
export function WorkflowTrail({ workspaceId, workflowId }: WorkflowHeaderProps) {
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
  const [renaming, setRenaming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const exportJson = useCallback(async () => {
    if (!workflow) return
    try {
      const { downloadFile, generateWorkflowJson, sanitizePathSegment } = await loadImportExport()
      const withValues = getWorkflowWithValues(workflowId, workspaceId)
      if (!withValues?.state) throw new Error('No workflow state found')
      const variables = useVariablesStore.getState().getVariablesByWorkflowId(workflowId)
      const json = generateWorkflowJson(withValues.state, {
        workflowId,
        name: workflow.name,
        description: workflow.description,
        variables: variables.map((variable) => ({
          id: variable.id,
          name: variable.name,
          type: variable.type,
          value: variable.value,
        })),
      })
      downloadFile(json, `${sanitizePathSegment(workflow.name)}.json`, 'application/json')
    } catch (error) {
      logger.error('Failed to export workflow as JSON', { error })
      toast.error('Failed to export workflow')
    }
  }, [workflow, workflowId, workspaceId])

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

  const actions: MenuAction[] = [
    {
      id: 'rename',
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
      disabled: !userPermissions.canEdit || !workflow,
      onSelect: () => void exportJson(),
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

  const items: BreadcrumbItem[] = [
    { id: 'workflows', label: 'Workflows', href: hrefFor(listHref(workspaceId)) },
    ...folderChain(folders, workflow?.folderId).map((folder) => ({
      id: folder.id,
      label: folder.name,
      href: hrefFor(listHref(workspaceId, folder.id)),
    })),
    ...(workflow ? [{ id: workflowId, label: workflow.name, actions }] : []),
  ]

  return (
    <>
      <Breadcrumbs label='Location' items={items} />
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
          router.push(hrefFor(listHref(workspaceId, workflow?.folderId ?? undefined)))
        }}
      />
    </>
  )
}

/**
 * The legacy Run button and more menu: Run (Mod+Enter) or Stop, gated by the workspace's usage
 * limit as in legacy, then auto-layout, Variables and the workflow lock.
 */
export function WorkflowActions({ workspaceId, workflowId }: WorkflowHeaderProps) {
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
  const { handleAutoLayout } = useAutoLayout(activeWorkflowId || null, CANVAS_VIEWPORT_OPTIONS)
  const [isAutoLayouting, setIsAutoLayouting] = useState(false)
  const { hasBlocks, hasLockedBlocks, allBlocksLocked } = useWorkflowStore(
    useShallow((state) => {
      const blocks = Object.values(state.blocks)
      return {
        hasBlocks: blocks.length > 0,
        hasLockedBlocks: blocks.some((block) => block.locked),
        allBlocksLocked: blocks.length > 0 && blocks.every((block) => block.locked),
      }
    })
  )
  const { collaborativeBatchToggleLocked } = useCollaborativeWorkflow()
  const { isOpen: variablesOpen, setIsOpen: setVariablesOpen } = useVariablesModalStore(
    useShallow((state) => ({ isOpen: state.isOpen, setIsOpen: state.setIsOpen }))
  )
  const { handleRunWorkflow, handleCancelExecution, isExecuting } = useWorkflowExecution()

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
        if (isExecuting) void handleCancelExecution()
        else void run()
      },
      overrides: { allowInEditable: false },
    }),
  ])

  const autoLayout = useCallback(async () => {
    if (isExecuting || !canMutateWorkflow || isAutoLayouting) return
    setIsAutoLayouting(true)
    try {
      const result = await handleAutoLayout()
      if (!result.success && result.error) toast.error(result.error)
    } finally {
      setIsAutoLayouting(false)
    }
  }, [isExecuting, canMutateWorkflow, isAutoLayouting, handleAutoLayout])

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
        shortcut: '⇧L',
        disabled: isExecuting || !canMutateWorkflow || isAutoLayouting || hasLockedBlocks,
        disabledReason: hasLockedBlocks ? 'Unlock blocks to use auto-layout' : undefined,
        onSelect: () => void autoLayout(),
      },
      {
        id: 'variables',
        label: variablesOpen ? 'Hide variables' : 'Variables',
        icon: 'I050',
        onSelect: () => setVariablesOpen(!variablesOpen),
      },
      ...(userPermissions.canAdmin
        ? [
            {
              id: 'lock',
              label: allBlocksLocked ? 'Unlock workflow' : 'Lock workflow',
              icon: 'I136' as const,
              disabled: !hasBlocks || workflowLocked,
              disabledReason: workflowLocked
                ? 'Workflow is locked. Unlock it from the workflow notification or folder menu.'
                : undefined,
              onSelect: toggleLock,
            },
          ]
        : []),
    ],
    [
      isExecuting,
      canMutateWorkflow,
      isAutoLayouting,
      hasLockedBlocks,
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

  const canRun = userPermissions.canRead
  const runDisabled =
    !isExecuting && (isUsageGateLoading || (!canRun && !userPermissions.isLoading))

  return (
    <>
      <Menu label='Workflow actions' actions={menu} icon='I108' align='end' />
      <DeployButton workspaceId={workspaceId} workflowId={workflowId} />
      <Button
        size='sm'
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
