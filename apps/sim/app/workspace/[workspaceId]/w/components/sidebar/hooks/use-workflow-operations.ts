import { useCallback, useMemo } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { useRouter } from 'next/navigation'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { useCreateWorkflow, useWorkflowMap } from '@/hooks/queries/workflows'
import { clearPendingWorkflowDiff } from '@/stores/workflow-diff/clear-pending'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { generateCreativeWorkflowName } from '@/stores/workflows/registry/utils'

const logger = createLogger('useWorkflowOperations')

interface UseWorkflowOperationsProps {
  workspaceId: string
}

export function useWorkflowOperations({ workspaceId }: UseWorkflowOperationsProps) {
  const router = useRouter()
  const workflowsQuery = useWorkflowMap(workspaceId)
  const workflows = readableData(workflowsQuery)
  const workflowsFailed = isBlockingQueryError(workflowsQuery)
  const createWorkflowMutation = useCreateWorkflow()

  const regularWorkflows = useMemo(
    () =>
      Object.values(workflows ?? {})
        .filter((workflow) => workflow.workspaceId === workspaceId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    [workflows, workspaceId]
  )

  // `mutate` is stable; the mutation object it hangs off is a new literal every
  // render, so depending on the object would leave this callback unmemoized.
  const createWorkflowMutate = createWorkflowMutation.mutate

  const handleCreateWorkflow = useCallback((): Promise<string | null> => {
    clearPendingWorkflowDiff().catch((error) =>
      logger.error('Failed to clear the pending diff', { error })
    )

    const name = generateCreativeWorkflowName()
    const id = generateId()

    createWorkflowMutate({
      workspaceId,
      name,
      id,
      deduplicate: true,
    })

    useWorkflowRegistry.getState().markWorkflowCreating(id)
    router.push(`/workspace/${workspaceId}/w/${id}`)
    return Promise.resolve(id)
  }, [createWorkflowMutate, workspaceId, router])

  return {
    regularWorkflows,
    workflowsLoading: workflowsQuery.isLoading,
    workflowsFailed,
    workflowsFetching: workflowsQuery.isFetching,
    refetchWorkflows: workflowsQuery.refetch,
    isCreatingWorkflow: createWorkflowMutation.isPending,

    handleCreateWorkflow,
  }
}
