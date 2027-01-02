/**
 * React Query hooks for managing workflow metadata and mutations.
 */

import { useEffect } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import {
  keepPreviousData,
  skipToken,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { readableData } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import { revertToDeploymentVersionContract } from '@/lib/api/contracts/deployments'
import {
  createWorkflowContract,
  deleteWorkflowContract,
  duplicateWorkflowContract,
  type GetWorkflowResponseData,
  type ImportWorkflowAsSuperuserBody,
  importWorkflowAsSuperuserContract,
  type ImportWorkflowAsSuperuserResponse,
  reorderWorkflowsContract,
  restoreWorkflowContract,
  updateWorkflowContract,
} from '@/lib/api/contracts/workflows'
import { deploymentKeys } from '@/hooks/queries/deployments'
import { fetchDeploymentVersionState } from '@/hooks/queries/utils/fetch-deployment-version-state'
import { fetchWorkflowEnvelope } from '@/hooks/queries/utils/fetch-workflow-envelope'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import { invalidateWorkflowLists } from '@/hooks/queries/utils/invalidate-workflow-lists'
import { recentlyDeletedKeys } from '@/hooks/queries/utils/recently-deleted-keys'
import { getTopInsertionSortOrder } from '@/hooks/queries/utils/top-insertion-sort-order'
import { getWorkflows, removeWorkflowFromActiveCache } from '@/hooks/queries/utils/workflow-cache'
import { workflowKeys, type WorkflowQueryScope } from '@/hooks/queries/utils/workflow-keys'
import {
  getWorkflowListQueryOptions,
  mapWorkflow,
  WORKFLOW_LIST_STALE_TIME,
} from '@/hooks/queries/utils/workflow-list-query'
import { useFolderStore } from '@/stores/folders/store'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'
import { generateCreativeWorkflowName } from '@/stores/workflows/registry/utils'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('WorkflowQueries')

export { type WorkflowQueryScope, workflowKeys } from '@/hooks/queries/utils/workflow-keys'

const WORKFLOW_STATE_STALE_TIME = 30 * 1000
const WORKFLOW_DEPLOYMENT_VERSION_STATE_STALE_TIME = 5 * 60 * 1000

/**
 * Projects the in-state slice of the workflow envelope into the canvas-facing
 * `WorkflowState` shape consumed by preview/editor surfaces.
 */
function mapWorkflowState(data: GetWorkflowResponseData): WorkflowState {
  const wireState = data.state
  return {
    ...wireState,
    loops: wireState.loops ?? {},
    parallels: wireState.parallels ?? {},
    deployedAt: wireState.deployedAt ?? undefined,
  } as WorkflowState
}

/**
 * Fetches the full workflow state for a single workflow.
 * Used by workflow blocks to show a preview of the child workflow
 * and as a base query for input fields extraction.
 *
 * Derives the mapped `WorkflowState` from the shared envelope query via
 * `select`, so it shares one cache entry (and one request) with the registry
 * store's hydration and with `useWorkflowStates`.
 */
export function useWorkflowState(workflowId: string | undefined) {
  return useQuery({
    queryKey: workflowKeys.state(workflowId),
    queryFn: workflowId ? ({ signal }) => fetchWorkflowEnvelope(workflowId, signal) : skipToken,
    select: mapWorkflowState,
    staleTime: WORKFLOW_STATE_STALE_TIME,
  })
}

/**
 * The workflow lists of a few other workspaces, one read each: the owners of resources a chat
 * opened from outside the current workspace. For every workspace in an organization, read the
 * organization-scoped list instead.
 */
export function useOwnerWorkflowLists(owners: readonly string[]) {
  return useQueries({
    queries: owners.map((owner) => getWorkflowListQueryOptions(owner)),
    combine: workflowListData,
  })
}

/** Keeps one owner's list per entry; the combined array is structurally shared across renders. */
function workflowListData<T>(results: readonly { data?: T }[]): (T | undefined)[] {
  return results.map((result) => result.data)
}

/**
 * Batched workflow-state fetch for callers that need state for several
 * workflows at once (e.g. a table with multiple workflow groups). One
 * subscription per unique workflow id — duplicates in `workflowIds` are
 * collapsed before subscribing so N consumers of the same id don't each
 * register their own observer.
 */
export function useWorkflowStates(
  workflowIds: ReadonlyArray<string | undefined>
): Map<string, WorkflowState | null> {
  const uniqueIds = Array.from(new Set(workflowIds.filter((id): id is string => Boolean(id))))
  const results = useQueries({
    queries: uniqueIds.map((id) => ({
      queryKey: workflowKeys.state(id),
      queryFn: ({ signal }: { signal?: AbortSignal }) => fetchWorkflowEnvelope(id, signal),
      select: mapWorkflowState,
      staleTime: WORKFLOW_STATE_STALE_TIME,
      // Read-only preview consumer that fans out one full workflow envelope
      // per id. Left off the desktop focus-refetch default so returning to a
      // table with many workflow columns doesn't fire N heavy envelope
      // fetches at once. No-op on the web (default is already false).
      refetchOnWindowFocus: false as const,
    })),
  })
  const map = new Map<string, WorkflowState | null>()
  uniqueIds.forEach((id, i) => {
    map.set(id, (results[i].data as WorkflowState | null | undefined) ?? null)
  })
  return map
}

/**
 * Reads one workflow's canonical detail for a surface that opens a workflow missing from the
 * workspace's cached list. When the detail is this workspace's and not archived, it is added to
 * that list, since only the authorized detail can seed the sidebar's metadata (its real folder
 * included). Subscribes to the unselected envelope: a disabled observer on the canvas hydration
 * query can cancel the registry's imperative fetch when StrictMode detaches it.
 */
export function useWorkflowDetailIntoList(workspaceId: string, workflowId: string) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: workflowKeys.state(workflowId),
    queryFn: ({ signal }) => fetchWorkflowEnvelope(workflowId, signal),
    staleTime: WORKFLOW_STATE_STALE_TIME,
  })
  const detail = readableData(query)
  useEffect(() => {
    if (!detail || detail.workspaceId !== workspaceId || detail.archivedAt) return
    const metadata = mapWorkflow({
      ...detail,
      createdAt: detail.createdAt.toISOString(),
      updatedAt: detail.updatedAt.toISOString(),
      archivedAt: null,
    })
    queryClient.setQueryData<WorkflowMetadata[]>(workflowKeys.list(workspaceId), (current = []) =>
      current.some((workflow) => workflow.id === workflowId) ? current : [...current, metadata]
    )
  }, [detail, queryClient, workflowId, workspaceId])
  return query
}

export function useWorkflows(
  workspaceId?: string,
  options?: { scope?: WorkflowQueryScope; enabled?: boolean }
) {
  const { scope = 'active' } = options || {}

  return useQuery({
    queryKey: workflowKeys.list(workspaceId, scope),
    queryFn: workspaceId ? getWorkflowListQueryOptions(workspaceId, scope).queryFn : skipToken,
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
    staleTime: WORKFLOW_LIST_STALE_TIME,
  })
}

const selectWorkflowMap = (data: WorkflowMetadata[]): Record<string, WorkflowMetadata> =>
  Object.fromEntries(data.map((w) => [w.id, w]))

/**
 * Returns workflows as a `Record<string, WorkflowMetadata>` keyed by ID.
 * Uses the `select` option so the transformation runs inside React Query
 * with structural sharing — components only re-render when the record changes.
 */
export function useWorkflowMap(workspaceId?: string, options?: { scope?: WorkflowQueryScope }) {
  const { scope = 'active' } = options || {}

  return useQuery({
    queryKey: workflowKeys.list(workspaceId, scope),
    queryFn: workspaceId ? getWorkflowListQueryOptions(workspaceId, scope).queryFn : skipToken,
    placeholderData: keepPreviousData,
    staleTime: WORKFLOW_LIST_STALE_TIME,
    select: selectWorkflowMap,
  })
}

interface CreateWorkflowVariables {
  workspaceId: string
  name?: string
  description?: string
  folderId?: string | null
  sortOrder?: number
  id?: string
  deduplicate?: boolean
}

interface CreateWorkflowMutationData {
  id: string
  name: string
  description?: string
  workspaceId: string
  folderId?: string | null
  sortOrder: number
  subBlockValues?: Record<string, Record<string, unknown>>
}

/**
 * The sub-block store reaches the block registry, so creating a workflow from the sidebar loads
 * it on demand: started with the request, awaited to seed the new workflow's values. The
 * editor the user lands in loads it anyway.
 */
const loadSubBlockStore = () => import('@/stores/workflows/subblock/store')

export function useCreateWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (variables: CreateWorkflowVariables): Promise<CreateWorkflowMutationData> => {
      const { workspaceId, name, description, folderId, sortOrder, id, deduplicate } = variables

      logger.info(`Creating new workflow in workspace: ${workspaceId}`)

      const createdWorkflow = await requestJson(createWorkflowContract, {
        body: {
          id,
          name: name || generateCreativeWorkflowName(),
          description,
          workspaceId,
          folderId: folderId || null,
          sortOrder,
          deduplicate,
        },
      })
      const workflowId = createdWorkflow.id

      logger.info(`Successfully created workflow ${workflowId}`)

      return {
        id: workflowId,
        name: createdWorkflow.name,
        description: createdWorkflow.description,
        workspaceId,
        folderId: createdWorkflow.folderId,
        sortOrder: createdWorkflow.sortOrder ?? 0,
        subBlockValues: createdWorkflow.subBlockValues,
      }
    },
    onMutate: async (variables) => {
      loadSubBlockStore().catch(() => {})
      await queryClient.cancelQueries({
        queryKey: workflowKeys.list(variables.workspaceId, 'active'),
      })

      const snapshot = queryClient.getQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active')
      )

      const tempId = variables.id ?? generateId()
      let sortOrder: number
      if (variables.sortOrder !== undefined) {
        sortOrder = variables.sortOrder
      } else {
        const currentWorkflows = Object.fromEntries(
          getWorkflows(variables.workspaceId).map((w) => [w.id, w])
        )
        sortOrder = getTopInsertionSortOrder(
          currentWorkflows,
          getFolderMap(variables.workspaceId),
          variables.workspaceId,
          variables.folderId
        )
      }

      const optimistic: WorkflowMetadata = {
        id: tempId,
        name: variables.name || generateCreativeWorkflowName(),
        lastModified: new Date(),
        createdAt: new Date(),
        description: variables.description ?? '',
        workspaceId: variables.workspaceId,
        folderId: variables.folderId || null,
        sortOrder,
        locked: false,
      }

      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) => [...(old ?? []), optimistic]
      )
      logger.info(`[CreateWorkflow] Added optimistic entry: ${tempId}`)

      return { snapshot, tempId }
    },
    onSuccess: async (data, variables, context) => {
      if (!context) return
      const { tempId } = context

      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) =>
          (old ?? []).map((w) =>
            w.id === tempId
              ? {
                  id: data.id,
                  name: data.name,
                  lastModified: new Date(),
                  createdAt: new Date(),
                  description: data.description,
                  workspaceId: data.workspaceId,
                  folderId: data.folderId,
                  sortOrder: data.sortOrder,
                }
              : w
          )
      )

      if (tempId !== data.id) {
        useFolderStore.setState((state) => {
          const selectedWorkflows = new Set(state.selectedWorkflows)
          if (selectedWorkflows.has(tempId)) {
            selectedWorkflows.delete(tempId)
            selectedWorkflows.add(data.id)
          }
          return { selectedWorkflows }
        })
      }

      const { subBlockValues } = data
      if (subBlockValues) {
        try {
          const { useSubBlockStore } = await loadSubBlockStore()
          useSubBlockStore.setState((state) => ({
            workflowValues: { ...state.workflowValues, [data.id]: subBlockValues },
          }))
        } catch (error) {
          logger.warn('Could not seed the new workflow values; the editor loads them', {
            workflowId: data.id,
            error,
          })
        }
      }

      logger.info(`[CreateWorkflow] Success, replaced temp entry ${tempId}`)

      useWorkflowRegistry.getState().markWorkflowCreated(data.id)
    },
    onError: (_error, variables, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(
          workflowKeys.list(variables.workspaceId, 'active'),
          context.snapshot
        )
        logger.info('[CreateWorkflow] Rolled back to previous state')
      }

      useWorkflowRegistry.getState().markWorkflowCreated(null)
    },
    onSettled: (_data, _error, variables) => {
      return invalidateWorkflowLists(queryClient, variables.workspaceId, ['active', 'archived'])
    },
  })
}

interface DuplicateWorkflowVariables {
  workspaceId: string
  sourceId: string
  name: string
  description?: string
  folderId?: string | null
  newId?: string
}

interface DuplicateWorkflowMutationData {
  id: string
  name: string
  description?: string
  workspaceId: string
  folderId?: string | null
  sortOrder: number
  locked: boolean
  blocksCount: number
  edgesCount: number
  subflowsCount: number
}

export function useDuplicateWorkflowMutation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (
      variables: DuplicateWorkflowVariables
    ): Promise<DuplicateWorkflowMutationData> => {
      const { workspaceId, sourceId, name, description, folderId, newId } = variables

      logger.info(`Duplicating workflow ${sourceId} in workspace: ${workspaceId}`)

      const duplicatedWorkflow = await requestJson(duplicateWorkflowContract, {
        params: { id: sourceId },
        body: {
          name,
          description,
          workspaceId,
          folderId: folderId ?? null,
          newId,
        },
      })

      logger.info(`Successfully duplicated workflow ${sourceId} to ${duplicatedWorkflow.id}`, {
        blocksCount: duplicatedWorkflow.blocksCount,
        edgesCount: duplicatedWorkflow.edgesCount,
        subflowsCount: duplicatedWorkflow.subflowsCount,
      })

      return {
        id: duplicatedWorkflow.id,
        name: duplicatedWorkflow.name || name,
        description: duplicatedWorkflow.description || description,
        workspaceId,
        folderId: duplicatedWorkflow.folderId ?? folderId,
        sortOrder: duplicatedWorkflow.sortOrder ?? 0,
        locked: duplicatedWorkflow.locked,
        blocksCount: duplicatedWorkflow.blocksCount || 0,
        edgesCount: duplicatedWorkflow.edgesCount || 0,
        subflowsCount: duplicatedWorkflow.subflowsCount || 0,
      }
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({
        queryKey: workflowKeys.list(variables.workspaceId, 'active'),
      })

      const snapshot = queryClient.getQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active')
      )
      const tempId = variables.newId ?? generateId()

      const currentWorkflows = Object.fromEntries(
        getWorkflows(variables.workspaceId).map((w) => [w.id, w])
      )
      const targetFolderId = variables.folderId ?? null

      const optimistic: WorkflowMetadata = {
        id: tempId,
        name: variables.name,
        lastModified: new Date(),
        createdAt: new Date(),
        description: variables.description,
        workspaceId: variables.workspaceId,
        folderId: targetFolderId,
        sortOrder: getTopInsertionSortOrder(
          currentWorkflows,
          getFolderMap(variables.workspaceId),
          variables.workspaceId,
          targetFolderId
        ),
        locked: false,
      }

      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) => [...(old ?? []), optimistic]
      )
      logger.info(`[DuplicateWorkflow] Added optimistic entry: ${tempId}`)

      return { snapshot, tempId }
    },
    onSuccess: (data, variables, context) => {
      if (!context) return
      const { tempId } = context

      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) =>
          (old ?? []).map((w) =>
            w.id === tempId
              ? {
                  id: data.id,
                  name: data.name,
                  lastModified: new Date(),
                  createdAt: new Date(),
                  description: data.description,
                  workspaceId: data.workspaceId,
                  folderId: data.folderId,
                  sortOrder: data.sortOrder,
                  locked: data.locked,
                }
              : w
          )
      )

      if (tempId !== data.id) {
        useFolderStore.setState((state) => {
          const selectedWorkflows = new Set(state.selectedWorkflows)
          if (selectedWorkflows.has(tempId)) {
            selectedWorkflows.delete(tempId)
            selectedWorkflows.add(data.id)
          }
          return { selectedWorkflows }
        })
      }

      logger.info(`[DuplicateWorkflow] Success, replaced temp entry ${tempId}`)
    },
    onError: (_error, variables, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(
          workflowKeys.list(variables.workspaceId, 'active'),
          context.snapshot
        )
        logger.info('[DuplicateWorkflow] Rolled back to previous state')
      }
    },
    onSettled: (_data, _error, variables) =>
      invalidateWorkflowLists(queryClient, variables.workspaceId),
  })
}

interface UpdateWorkflowVariables {
  workspaceId: string
  workflowId: string
  metadata: Partial<WorkflowMetadata>
}

export function useUpdateWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (variables: UpdateWorkflowVariables) => {
      const { workflow: updatedWorkflow } = await requestJson(updateWorkflowContract, {
        params: { id: variables.workflowId },
        body: variables.metadata,
      })

      return mapWorkflow(updatedWorkflow)
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({
        queryKey: workflowKeys.list(variables.workspaceId, 'active'),
      })

      const snapshot = queryClient.getQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active')
      )

      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) =>
          (old ?? []).map((w) =>
            w.id === variables.workflowId
              ? { ...w, ...variables.metadata, lastModified: new Date() }
              : w
          )
      )

      return { snapshot }
    },
    onError: (_error, variables, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(
          workflowKeys.list(variables.workspaceId, 'active'),
          context.snapshot
        )
      }
    },
    onSettled: (_data, _error, variables) => {
      return invalidateWorkflowLists(queryClient, variables.workspaceId)
    },
  })
}

interface DeleteWorkflowVariables {
  workspaceId: string
  workflowId: string
}

export function useDeleteWorkflowMutation() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (variables: DeleteWorkflowVariables) => {
      await requestJson(deleteWorkflowContract, {
        params: { id: variables.workflowId },
      })

      logger.info(`Successfully deleted workflow ${variables.workflowId} from database`)
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({
        queryKey: workflowKeys.list(variables.workspaceId, 'active'),
      })

      const snapshot = removeWorkflowFromActiveCache(
        queryClient,
        variables.workspaceId,
        variables.workflowId
      )

      return { snapshot }
    },
    onError: (_error, variables, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(
          workflowKeys.list(variables.workspaceId, 'active'),
          context.snapshot
        )
      }
    },
    onSettled: (_data, _error, variables) => {
      return invalidateWorkflowLists(queryClient, variables.workspaceId, ['active', 'archived'])
    },
  })
}

export function useDeploymentVersionState(
  workflowId: string | null,
  version: number | null,
  expectedDeploymentVersionId?: string
) {
  return useQuery({
    queryKey: workflowKeys.deploymentVersion(
      workflowId ?? undefined,
      version ?? undefined,
      expectedDeploymentVersionId
    ),
    queryFn:
      workflowId && version !== null
        ? ({ signal }) =>
            fetchDeploymentVersionState(workflowId, version, signal, expectedDeploymentVersionId)
        : skipToken,
    staleTime: WORKFLOW_DEPLOYMENT_VERSION_STATE_STALE_TIME,
  })
}

interface RevertToVersionVariables {
  workflowId: string
  version: number
}

export function useRevertToVersion() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workflowId, version }: RevertToVersionVariables): Promise<void> => {
      await requestJson(revertToDeploymentVersionContract, {
        params: { id: workflowId, version },
      })
    },
    onSettled: (_data, _error, variables) => {
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: workflowKeys.state(variables.workflowId),
        }),
        queryClient.invalidateQueries({
          queryKey: deploymentKeys.info(variables.workflowId),
        }),
        queryClient.invalidateQueries({
          queryKey: deploymentKeys.deployedState(variables.workflowId),
        }),
        queryClient.invalidateQueries({
          queryKey: deploymentKeys.versions(variables.workflowId),
        }),
      ])
    },
  })
}

interface ReorderWorkflowsVariables {
  workspaceId: string
  updates: Array<{
    id: string
    sortOrder: number
    folderId?: string | null
  }>
}

export function useReorderWorkflows() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (variables: ReorderWorkflowsVariables): Promise<void> => {
      await requestJson(reorderWorkflowsContract, { body: variables })
    },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({
        queryKey: workflowKeys.list(variables.workspaceId, 'active'),
      })

      const snapshot = queryClient.getQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active')
      )

      const updateMap = new Map(variables.updates.map((u) => [u.id, u]))
      queryClient.setQueryData<WorkflowMetadata[]>(
        workflowKeys.list(variables.workspaceId, 'active'),
        (old) =>
          (old ?? []).map((w) => {
            const update = updateMap.get(w.id)
            if (!update) return w
            return {
              ...w,
              sortOrder: update.sortOrder,
              folderId: update.folderId !== undefined ? update.folderId : w.folderId,
            }
          })
      )

      return { snapshot }
    },
    onError: (_error, variables, context) => {
      if (context?.snapshot) {
        queryClient.setQueryData(
          workflowKeys.list(variables.workspaceId, 'active'),
          context.snapshot
        )
      }
    },
    onSettled: (_data, _error, variables) => {
      return invalidateWorkflowLists(queryClient, variables.workspaceId)
    },
  })
}

export function useImportWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      workflowId,
      targetWorkspaceId,
    }: ImportWorkflowAsSuperuserBody): Promise<ImportWorkflowAsSuperuserResponse> => {
      return requestJson(importWorkflowAsSuperuserContract, {
        body: { workflowId, targetWorkspaceId },
      })
    },
    onSettled: (_data, _error, variables) => {
      return invalidateWorkflowLists(queryClient, variables.targetWorkspaceId)
    },
  })
}

export function useRestoreWorkflow() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ workflowId }: { workflowId: string; workspaceId: string }) => {
      return requestJson(restoreWorkflowContract, { params: { id: workflowId } })
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: recentlyDeletedKeys.lists() })
      return invalidateWorkflowLists(queryClient, variables.workspaceId, ['active', 'archived'])
    },
  })
}
