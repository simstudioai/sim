'use client'

import { useEffect } from 'react'
import { Chip, cn } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { ReactFlowProvider } from '@xyflow/react'
import { useParams, useRouter } from 'next/navigation'
import { EmptyState } from '@/components/empty-state/empty-state'
import { ResourceLoadError } from '@/components/resource-states'
import { ApplicationLoading } from '@/app/_shell/application-loading'
import { WorkflowScopeProvider } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { Panel, Terminal } from '@/app/workspace/[workspaceId]/w/[workflowId]/components'
import { useWorkflowOperations } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks'
import { useWorkflows } from '@/hooks/queries/workflows'

const logger = createLogger('WorkflowsPage')

export default function WorkflowsPage() {
  const router = useRouter()
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const {
    data: workflows = [],
    isLoading,
    isError,
    isFetching,
    isPlaceholderData,
    refetch,
  } = useWorkflows(workspaceId)
  const { handleCreateWorkflow, isCreatingWorkflow } = useWorkflowOperations({ workspaceId })
  const { hasEditRole, editPausedReason } = useUserPermissionsContext()

  // An id rather than the filtered array: `data` defaults to a fresh `[]` while
  // the query has no data, so an array dependency would re-fire this on every
  // render — exactly during the load this page exists to cover.
  const firstWorkflowId = workflows.find((w) => w.workspaceId === workspaceId)?.id
  const isResolving = isLoading || isPlaceholderData
  const loadFailed = isError && !firstWorkflowId

  useEffect(() => {
    if (isResolving) return

    if (loadFailed) {
      logger.error('Failed to load workflows for workspace')
      return
    }

    if (firstWorkflowId) {
      router.replace(`/workspace/${workspaceId}/w/${firstWorkflowId}`)
    }
  }, [isResolving, loadFailed, firstWorkflowId, workspaceId, router])

  /**
   * A workspace can legitimately reach zero workflows — deleting the last one,
   * archiving them all, or creating a workspace with `skipDefaultWorkflow`. This
   * is the terminal state for those paths now that the chat composer is no
   * longer a landing option, so it has to offer a way out rather than spin.
   */
  const isEmpty = !isResolving && !loadFailed && !firstWorkflowId

  return (
    <div className='flex size-full flex-col overflow-hidden bg-[var(--bg)]'>
      <div className='relative size-full flex-1 bg-[var(--bg)]'>
        <div
          className={cn(
            'workflow-container flex h-full bg-[var(--bg)]',
            !isEmpty && 'items-center justify-center'
          )}
        >
          {loadFailed ? (
            // This is the landing route now, so a failed list fetch would
            // otherwise spin forever with nothing but a log line.
            <ResourceLoadError
              message="Couldn't load workflows"
              isRetrying={isFetching}
              onRetry={() => void refetch()}
            />
          ) : isEmpty ? (
            <EmptyState
              title='No workflows yet'
              description={hasEditRole ? undefined : 'Ask a workspace admin to create one'}
              action={
                // The create mutation navigates optimistically, so offering it without write
                // access would strand a read-only member on a workflow the server declined to create.
                hasEditRole && (
                  <Chip
                    variant='primary'
                    onClick={handleCreateWorkflow}
                    disabled={Boolean(editPausedReason) || isCreatingWorkflow}
                    disabledReason={editPausedReason}
                  >
                    {isCreatingWorkflow ? 'Creating…' : 'New workflow'}
                  </Chip>
                )
              }
            />
          ) : (
            <ApplicationLoading fullScreen={false} />
          )}
        </div>
        <WorkflowScopeProvider workspaceId={workspaceId} workflowId={null}>
          <ReactFlowProvider>
            <Panel />
          </ReactFlowProvider>
        </WorkflowScopeProvider>
      </div>
      <Terminal />
    </div>
  )
}
