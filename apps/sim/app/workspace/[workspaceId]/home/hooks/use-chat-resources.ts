import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useRef,
  useState,
} from 'react'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  addMothershipChatResourceContract,
  removeMothershipChatResourceContract,
  reorderMothershipChatResourcesContract,
} from '@/lib/api/contracts/mothership-chats'
import type { MothershipTableViewContext } from '@/lib/api/contracts/mothership-resources'
import { ResourcePersistenceQueue } from '@/lib/mothership/resources/client-persistence-queue'
import {
  type ChatResourceAddress,
  chatResourceKeyFor,
  getChatResourceSelectionId,
  isAddressableResource,
  isEphemeralResource,
  mergeChatResource,
  type MothershipResourceUpdate,
  reorderStoredChatResources,
} from '@/lib/mothership/resources/types'
import { getQueryClient } from '@/app/_shell/providers/get-query-client'
import type { MothershipResource } from '@/app/workspace/[workspaceId]/home/types'
import { type MothershipChatHistory, mothershipChatKeys } from '@/hooks/queries/mothership-chats'
import { fetchWorkflowEnvelope } from '@/hooks/queries/utils/fetch-workflow-envelope'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { getWorkflowListQueryOptions } from '@/hooks/queries/utils/workflow-list-query'
import { workflowKeys } from '@/hooks/queries/workflows'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'

const logger = createLogger('useChatResources')

/**
 * Hydrated workflow resources whose workflow exists neither in the fetched
 * server list nor in the local cache. The cache term protects a workflow the
 * agent created after the list snapshot was taken — the stream's registry
 * insert lands it in the cache before any refetch does.
 */
export function selectDeletedWorkflowResources(
  workflowResources: MothershipResource[],
  fetchedWorkflowIds: ReadonlySet<string>,
  cachedWorkflows: readonly WorkflowMetadata[]
): MothershipResource[] {
  const cachedIds = new Set(cachedWorkflows.map((workflow) => workflow.id))
  return workflowResources.filter(
    (resource) => !fetchedWorkflowIds.has(resource.id) && !cachedIds.has(resource.id)
  )
}

interface UseChatResourcesOptions {
  workspaceId: string | undefined
  desktopScopeId: string
  setActiveResourceId: Dispatch<SetStateAction<string | null>>
  chatIdRef: RefObject<string | undefined>
  selectedChatIdRef: RefObject<string | undefined>
  pendingChatKeyRef: RefObject<string>
}

/**
 * The chat's resource tabs: the list on screen, the writes that persist its changes to the chat
 * (queued while the chat id is still unknown, retried on the next history read), and the table
 * views a request attaches. The chat's history read merges the stored tabs in (`useChat`).
 */
export function useChatResources({
  workspaceId,
  desktopScopeId,
  setActiveResourceId,
  chatIdRef,
  selectedChatIdRef,
  pendingChatKeyRef,
}: UseChatResourcesOptions) {
  const [resources, setResources] = useState<MothershipResource[]>([])
  const resourcesRef = useRef(resources)
  resourcesRef.current = resources
  /**
   * Stored resources this client cannot display — the desktop-only panels when
   * there is no bridge. Held so they survive a session that never shows them:
   * a reorder sends the full stored set, and the server rejects one that does
   * not match what it has, so leaving them out would both break reordering and
   * make the tabs disappear for the desktop app too.
   */
  const undisplayableResourcesRef = useRef<MothershipResource[]>([])
  const queryClient = useQueryClient()
  const workspaceIdRef = useRef(workspaceId)
  workspaceIdRef.current = workspaceId
  const resourcePersistenceQueueRef = useRef<ResourcePersistenceQueue | null>(null)
  const pendingResourceReordersRef = useRef<Map<string, MothershipResource[]> | null>(null)
  const pendingResourceReorders = (pendingResourceReordersRef.current ??= new Map())
  const pendingResourceReorderFlushesRef = useRef<Map<string, Promise<void>> | null>(null)
  const pendingResourceReorderFlushes = (pendingResourceReorderFlushesRef.current ??= new Map())
  const refreshResourceHistory = useCallback(
    async (chatId: string) => {
      /** Cancel pre-write reads without rolling back newer optimistic changes. */
      const query = { queryKey: mothershipChatKeys.detail(chatId), exact: true }
      await queryClient.cancelQueries(query, { revert: false })
      queryClient.setQueryData<MothershipChatHistory>(query.queryKey, (current) => {
        const queue = resourcePersistenceQueueRef.current
        if (!current || !queue) return current
        const resources = queue.applyPendingUpdates(chatId, current.resources)
        const pendingOrder = pendingResourceReorders.get(chatId)
        return {
          ...current,
          resources: pendingOrder
            ? (reorderStoredChatResources(resources, pendingOrder, workspaceId) ?? resources)
            : resources,
        }
      })
      void queryClient.invalidateQueries(query)
    },
    [queryClient, workspaceId]
  )
  if (!resourcePersistenceQueueRef.current) {
    resourcePersistenceQueueRef.current = new ResourcePersistenceQueue({
      persist: async (chatId, update) => {
        const { clearViewId, ...resource } = update
        const result = await requestJson(addMothershipChatResourceContract, {
          body: {
            chatId,
            resource,
            ...(clearViewId === true ? { clearViewId: true as const } : {}),
          },
        })
        await refreshResourceHistory(chatId)
        return result
      },
      onError: (error) => {
        logger.warn('Failed to persist resource; will retry on next hydration', error)
      },
      chatWorkspaceId: () => workspaceIdRef.current,
    })
  }
  const resourcePersistenceQueue = resourcePersistenceQueueRef.current

  const tableViewContextsRef = useRef({
    scopeId: desktopScopeId,
    views: new Map<string, MothershipTableViewContext>(),
  })
  if (tableViewContextsRef.current.scopeId !== desktopScopeId) {
    tableViewContextsRef.current = { scopeId: desktopScopeId, views: new Map() }
  }
  for (const tableId of tableViewContextsRef.current.views.keys()) {
    if (!resources.some((resource) => resource.type === 'table' && resource.id === tableId)) {
      tableViewContextsRef.current.views.delete(tableId)
    }
  }
  const setTableViewContext = useCallback(
    (tableId: string, context: MothershipTableViewContext) => {
      if (tableViewContextsRef.current.scopeId !== desktopScopeId) return
      if (
        !resourcesRef.current.some(
          (resource) => resource.type === 'table' && resource.id === tableId
        )
      )
        return
      tableViewContextsRef.current.views.set(tableId, context)
    },
    [desktopScopeId]
  )

  const flushPendingResourceReorder = useCallback(
    (chatId: string): Promise<void> => {
      const activeFlush = pendingResourceReorderFlushes.get(chatId)
      if (activeFlush) return activeFlush

      const flush = async () => {
        while (true) {
          const pendingOrder = pendingResourceReorders.get(chatId)
          if (!pendingOrder) return
          if (resourcePersistenceQueue.hasPendingIdentityChanges(chatId)) return

          const inFlightWrites = resourcePersistenceQueue.getInFlightWrites(chatId)
          if (inFlightWrites.length > 0) {
            await Promise.allSettled(inFlightWrites)
            continue
          }

          if (pendingOrder.length === 0) {
            pendingResourceReorders.delete(chatId)
            return
          }
          try {
            await requestJson(reorderMothershipChatResourcesContract, {
              body: { chatId, resources: pendingOrder },
            })
            await refreshResourceHistory(chatId)
            if (pendingResourceReorders.get(chatId) === pendingOrder) {
              pendingResourceReorders.delete(chatId)
            }
          } catch (error) {
            // 400 is the server rejecting the body's identity set — a tab was
            // closed after this order was captured. Replaying it verbatim can
            // only fail again, so drop it and let the next reorder or hydration
            // re-establish the order. Everything else (offline, 401, 5xx) is
            // transient and keeps the body for the next retry.
            const unsatisfiable = isApiClientError(error) && error.status === 400
            if (unsatisfiable && pendingResourceReorders.get(chatId) === pendingOrder) {
              pendingResourceReorders.delete(chatId)
            }
            logger.warn(
              unsatisfiable
                ? 'Discarded a resource reorder the server rejected'
                : 'Failed to persist resource reorder; will retry on next hydration',
              error
            )
            return
          }
        }
      }
      const tracked = flush().finally(() => {
        if (pendingResourceReorderFlushes.get(chatId) === tracked) {
          pendingResourceReorderFlushes.delete(chatId)
        }
      })
      pendingResourceReorderFlushes.set(chatId, tracked)
      return tracked
    },
    [
      pendingResourceReorderFlushes,
      pendingResourceReorders,
      refreshResourceHistory,
      resourcePersistenceQueue,
    ]
  )

  const flushPendingResources = useCallback(
    async (chatId: string, sourceScopeId: string = chatId) => {
      if (resourcePersistenceQueue.getPendingResourceKeys(sourceScopeId).size > 0) {
        await resourcePersistenceQueue.flush(chatId, sourceScopeId)
      }
      await flushPendingResourceReorder(chatId)
    },
    [flushPendingResourceReorder, resourcePersistenceQueue]
  )

  const addResource = useCallback(
    (resourceUpdate: MothershipResourceUpdate): boolean => {
      // The single fan-in for tab creation, so the invariant lives here.
      if (!isAddressableResource(resourceUpdate)) {
        logger.warn('Ignored a resource with no id', {
          type: resourceUpdate.type,
          title: resourceUpdate.title,
        })
        return false
      }
      const keyOf = chatResourceKeyFor(workspaceId)
      const existing = resourcesRef.current.find((r) => keyOf(r) === keyOf(resourceUpdate))
      const resource = mergeChatResource(existing, resourceUpdate)
      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      if (persistChatId && !isEphemeralResource(resource)) {
        queryClient.setQueryData<MothershipChatHistory>(
          mothershipChatKeys.detail(persistChatId),
          (current) => {
            if (!current) return current
            const cached = current.resources.find((item) => keyOf(item) === keyOf(resource))
            const merged = mergeChatResource(cached, resourceUpdate)
            if (cached === merged) return current
            return {
              ...current,
              resources: cached
                ? current.resources.map((item) => (keyOf(item) === keyOf(resource) ? merged : item))
                : [...current.resources, merged],
            }
          }
        )
      }
      if (existing && resource === existing && resourceUpdate.clearViewId !== true) {
        return false
      }

      setResources((prev) => {
        const current = prev.find((r) => keyOf(r) === keyOf(resource))
        if (!current) return [...prev, resource]
        const merged = mergeChatResource(current, resourceUpdate)
        return merged === current
          ? prev
          : prev.map((r) => (keyOf(r) === keyOf(resource) ? merged : r))
      })
      // Synthetic result/preview panels are in-memory only. The browser tab
      // metadata is persisted even though its live page remains desktop-owned.
      if (isEphemeralResource(resource)) {
        return true
      }

      const persistenceScopeId = persistChatId ?? pendingChatKeyRef.current
      resourcePersistenceQueue.enqueue(resourceUpdate, persistChatId, persistenceScopeId, existing)
      return existing === undefined
    },
    [
      chatIdRef,
      pendingChatKeyRef,
      queryClient,
      resourcePersistenceQueue,
      selectedChatIdRef,
      workspaceId,
    ]
  )

  const removeResource = useCallback(
    (address: ChatResourceAddress) => {
      const keyOf = chatResourceKeyFor(workspaceId)
      const removedKey = keyOf(address)
      const matches = (resource: MothershipResource) => keyOf(resource) === removedKey
      const existing = resourcesRef.current.find(matches)
      // The open tab's own address, so a caller that only knows `type` and `id` still removes,
      // un-queues, and deletes the tab exactly as it was stored.
      const removed: ChatResourceAddress = existing ?? address
      const { type, id, workspaceId: resourceWorkspaceId, owner } = removed
      if (type === 'table') tableViewContextsRef.current.views.delete(id)
      setResources((prev) => prev.filter((r) => !matches(r)))
      const removedSelectionId = getChatResourceSelectionId(removed)
      setActiveResourceId((prev) => (prev === removedSelectionId ? null : prev))

      // Ephemeral panels were never persisted; nothing to delete server-side.
      if (isEphemeralResource(removed)) return

      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      const persistenceScopeId = persistChatId ?? pendingChatKeyRef.current
      if (persistChatId) {
        queryClient.setQueryData<MothershipChatHistory>(
          mothershipChatKeys.detail(persistChatId),
          (current) =>
            current && { ...current, resources: current.resources.filter((r) => !matches(r)) }
        )
      }
      const {
        inFlight: inFlightAdd,
        scheduleDelete,
        wasPending,
        wasPersisted,
      } = resourcePersistenceQueue.remove(
        removed,
        persistenceScopeId,
        Boolean(existing && persistChatId)
      )
      if (wasPending && !inFlightAdd && !wasPersisted) return

      if (!persistChatId) return
      scheduleDelete(persistChatId, async () => {
        const result = await requestJson(removeMothershipChatResourceContract, {
          body: {
            chatId: persistChatId,
            resourceType: type,
            resourceId: id,
            workspaceId: resourceWorkspaceId,
            owner,
          },
        })
        await refreshResourceHistory(persistChatId)
        return result
      })
    },
    [
      chatIdRef,
      pendingChatKeyRef,
      queryClient,
      refreshResourceHistory,
      resourcePersistenceQueue,
      selectedChatIdRef,
      workspaceId,
    ]
  )

  const discardPendingResourceUpsert = useCallback(
    (address: ChatResourceAddress) => {
      // An add queued before the chat id resolved stays in the provisional
      // bucket until a flush adopts it, so both scopes may hold it.
      const scopes = new Set([
        chatIdRef.current ?? selectedChatIdRef.current,
        pendingChatKeyRef.current,
      ])
      for (const scopeId of scopes) {
        if (scopeId) resourcePersistenceQueue.discardUpsert(address, scopeId)
      }
    },
    [chatIdRef, pendingChatKeyRef, resourcePersistenceQueue, selectedChatIdRef]
  )

  /**
   * Drops hydrated workflow tabs whose workflow no longer exists, so an old
   * chat cannot resurrect a deleted workflow. The workspace list is the fast
   * existence check; missing entries need an authorized detail read because a
   * personal delegation can also address another workspace. Persisted chat
   * resources alone never seed the sidebar. Confirmed 404s also remove the
   * resource from the stored chat so the tab stays gone next open.
   */
  const reconcileHydratedWorkflowResources = useCallback(
    async (chatId: string, workflowResources: MothershipResource[]) => {
      const byWorkspace = new Map<string, MothershipResource[]>()
      for (const resource of workflowResources) {
        const target = resource.workspaceId ?? workspaceId
        if (target) byWorkspace.set(target, [...(byWorkspace.get(target) ?? []), resource])
      }
      await Promise.all(
        [...byWorkspace].map(async ([targetWorkspaceId, scopedResources]) => {
          let existing: WorkflowMetadata[]
          try {
            existing = await getQueryClient().fetchQuery(
              getWorkflowListQueryOptions(targetWorkspaceId)
            )
          } catch {
            // Existence is unknowable right now; keep the tabs rather than delete
            // resources on a network failure. The next hydration retries.
            return
          }
          const missing = selectDeletedWorkflowResources(
            scopedResources,
            new Set(existing.map((workflow) => workflow.id)),
            getWorkflows(targetWorkspaceId)
          )
          for (const resource of missing) {
            if ((chatIdRef.current ?? selectedChatIdRef.current) !== chatId) return
            /** Personal delegation can read another workspace; absence from this list is not deletion. */
            try {
              await getQueryClient().fetchQuery({
                queryKey: workflowKeys.state(resource.id),
                queryFn: ({ signal }) => fetchWorkflowEnvelope(resource.id, signal),
                staleTime: 0,
              })
            } catch (error) {
              if (
                isApiClientError(error) &&
                error.status === 404 &&
                (chatIdRef.current ?? selectedChatIdRef.current) === chatId
              )
                removeResource(resource)
            }
          }
        })
      )
    },
    [chatIdRef, selectedChatIdRef, workspaceId, removeResource]
  )

  const reorderResources = useCallback(
    (newOrder: MothershipResource[]) => {
      setResources(newOrder)
      const persistChatId = chatIdRef.current ?? selectedChatIdRef.current
      if (!persistChatId) return
      const persistableResources = [
        ...newOrder.filter((resource) => !isEphemeralResource(resource)),
        ...undisplayableResourcesRef.current,
      ]
      pendingResourceReorders.set(persistChatId, persistableResources)
      void flushPendingResourceReorder(persistChatId)
    },
    [chatIdRef, flushPendingResourceReorder, pendingResourceReorders, selectedChatIdRef]
  )

  return {
    resources,
    setResources,
    resourcesRef,
    undisplayableResourcesRef,
    resourcePersistenceQueue,
    pendingResourceReorders,
    tableViewContextsRef,
    setTableViewContext,
    flushPendingResources,
    addResource,
    removeResource,
    discardPendingResourceUpsert,
    reconcileHydratedWorkflowResources,
    reorderResources,
  }
}
