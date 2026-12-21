'use client'

import { type RefObject, useRef } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { WorkflowCanvas } from '@/app/(product)/_components/workspace/workflows/canvas/workflow-canvas/workflow-canvas'
import {
  GlobalCommandsProvider,
  useRegisterGlobalCommands,
} from '@/app/(product)/_components/workspace/workflows/global-commands/global-commands'
import { useWorkflowListOperations } from '@/app/(product)/_components/workspace/workflows/workflows-route/operations'
import { WorkspaceRecordPage } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import {
  createCommand,
  useUserPermissionsContext,
  useWorkflowMap,
  WorkflowScopeProvider,
} from '@/app/(product)/_lib/data/workflows'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import {
  RightPanel,
  useRightPanelTab,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/right-panel/right-panel'
import { Terminal } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/terminal/terminal'
import type { ToolbarRef } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/toolbar/toolbar'
import { VariablesPanel } from '@/app/(product)/workspace/[workspaceId]/workflows/_components/variables/variables-panel'
import {
  BlockErrorChatHandoff,
  EditorShortcuts,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/workflow-editor/editor-commands'
import styles from '@/app/(product)/workspace/[workspaceId]/workflows/_components/workflow-editor/workflow-editor.module.css'
import {
  WorkflowSubject,
  workflowListHref,
} from '@/app/(product)/workspace/[workspaceId]/workflows/_components/workflow-header/workflow-header'

interface WorkflowEditorProps {
  workspaceId: string
  workflowId: string
}

/** Mod+Alt+F from outside a field: focuses the Toolbar tab's search. */
function ToolbarSearchCommand({ toolbarRef }: { toolbarRef: RefObject<ToolbarRef | null> }) {
  const [, select] = useRightPanelTab()
  useRegisterGlobalCommands(() => [
    createCommand({
      id: 'focus-toolbar-search',
      handler: () => {
        select('toolbar')
        toolbarRef.current?.focusSearch()
      },
      overrides: { allowInEditable: false },
    }),
  ])
  return null
}

/** The editor's shortcuts, with the viewer's edit access and the list's new-workflow command. */
function EditorCommands({ workspaceId }: { workspaceId: string }) {
  const { canEdit } = useUserPermissionsContext()
  const ops = useWorkflowListOperations(workspaceId)
  return (
    <EditorShortcuts
      workspaceId={workspaceId}
      canEdit={canEdit}
      onNewWorkflow={() => {
        if (!ops.isCreatingWorkflow) ops.createWorkflow(null)
      }}
    />
  )
}

/**
 * The Workflows tab's editor, a details page: Back to the workflow's folder, the workflow as its
 * subject row (its commands, Deploy, Run), then the canvas across the pane with the right panel
 * beside it. The terminal's slot is beneath the canvas in `.stage`.
 */
export function WorkflowEditor({ workspaceId, workflowId }: WorkflowEditorProps) {
  const toolbarRef = useRef<ToolbarRef>(null)
  const hrefFor = usePlatformHref()
  const workflows = useWorkflowMap(workspaceId)
  const folderId = workflows.data?.[workflowId]?.folderId ?? undefined
  const read: WorkspaceRead =
    workflows.status === 'error'
      ? {
          status: 'error',
          message: 'This workflow could not be loaded.',
          retrying: workflows.isFetching,
          onRetry: () => void workflows.refetch(),
        }
      : workflows.status === 'pending'
        ? { status: 'pending' }
        : { status: 'ready' }
  return (
    <WorkflowScopeProvider workspaceId={workspaceId} workflowId={workflowId}>
      <ReactFlowProvider>
        <GlobalCommandsProvider>
          <ToolbarSearchCommand toolbarRef={toolbarRef} />
          <EditorCommands workspaceId={workspaceId} />
          <BlockErrorChatHandoff />
          <WorkspaceRecordPage
            back={{ href: hrefFor(workflowListHref(workspaceId, folderId)) }}
            subject={<WorkflowSubject workspaceId={workspaceId} workflowId={workflowId} />}
            controls={null}
            read={read}
            layout='canvas'
          >
            <div className={styles.workspace}>
              <div className={styles.stage}>
                <WorkflowCanvas workspaceId={workspaceId} workflowId={workflowId} />
                <Terminal />
              </div>
              <RightPanel toolbarRef={toolbarRef} variables={<VariablesPanel />} />
            </div>
          </WorkspaceRecordPage>
        </GlobalCommandsProvider>
      </ReactFlowProvider>
    </WorkflowScopeProvider>
  )
}
