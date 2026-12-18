'use client'

import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { listOrganizationMembersContract } from '@/lib/api/contracts/organization'
import {
  getInactiveWorkspaceReportContract,
  listOrganizationWorkspaceDirectoryContract,
  type OrganizationWorkspaceGroup,
  updateInactiveWorkspaceReportContract,
} from '@/lib/api/contracts/organization-workspaces'
import {
  deleteRetiredWorkspaceContract,
  getRetiredWorkspaceReportContract,
  listRetiredWorkspaceItemsContract,
  moveRetiredWorkspaceItemsContract,
  transferRetiredWorkspaceContract,
} from '@/lib/api/contracts/retired-workspaces'
import type {
  MovableRetiredItemKind,
  RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { deleteWorkspaceContract } from '@/lib/api/contracts/workspaces'
import { invalidateWorkflowLists } from '@/hooks/queries/utils/invalidate-workflow-lists'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { organizationWorkspaceKeys } from '@/hooks/queries/utils/organization-workspace-keys'
import { tableKeys } from '@/hooks/queries/utils/table-keys'
import { invalidateWorkspaceFileReads } from '@/hooks/queries/utils/workspace-file-cache'
import { workspaceFilesKeys } from '@/hooks/queries/utils/workspace-file-keys'
import { workspaceKeys } from '@/hooks/queries/workspace'

const ORGANIZATION_WORKSPACE_DIRECTORY_STALE_TIME = 30 * 1000
const ORGANIZATION_MEMBER_SEARCH_STALE_TIME = 30 * 1000
const INACTIVE_WORKSPACE_REPORT_STALE_TIME = 60 * 1000
const RETIRED_WORKSPACE_REPORT_STALE_TIME = 30 * 1000
const RETIRED_ITEMS_PAGE_SIZE = 50
const DIRECTORY_PAGE_SIZE = 50
const MEMBER_SEARCH_PAGE_SIZE = 50

/**
 * One group of the organization's workspaces, a page at a time. A new search keeps the group's
 * current rows on screen until it answers; switching group never shows another group's rows.
 */
export function useOrganizationWorkspaceDirectory(
  organizationId: string,
  group: OrganizationWorkspaceGroup,
  search: string
) {
  return useInfiniteQuery({
    queryKey: organizationWorkspaceKeys.list(organizationId, group, search),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listOrganizationWorkspaceDirectoryContract, {
        params: { id: organizationId },
        query: {
          group,
          search: search || undefined,
          limit: DIRECTORY_PAGE_SIZE,
          cursor: pageParam,
        },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_WORKSPACE_DIRECTORY_STALE_TIME,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === organizationId && previousQuery.queryKey[5] === group
        ? previous
        : undefined,
  })
}

/**
 * Resolves a member's member workspace when asked, rather than one query per listed member: the
 * returned function reads it (or the cached answer) and gives its id, or null when they have none.
 */
export function useMemberWorkspaceLookup(organizationId: string) {
  const queryClient = useQueryClient()
  return (memberUserId: string) =>
    queryClient.fetchQuery({
      queryKey: organizationWorkspaceKeys.memberWorkspace(organizationId, memberUserId),
      queryFn: async ({ signal }) => {
        const { workspaces } = await requestJson(listOrganizationWorkspaceDirectoryContract, {
          params: { id: organizationId },
          query: { group: 'member', memberUserId, limit: 1 },
          signal,
        })
        return workspaces[0]?.id ?? null
      },
      staleTime: ORGANIZATION_WORKSPACE_DIRECTORY_STALE_TIME,
    })
}

/** Organization members whose name or email matches `search`, searched on the server. */
export function useOrganizationMemberSearch(
  organizationId: string,
  search: string,
  options: { enabled: boolean }
) {
  return useInfiniteQuery({
    queryKey: organizationKeys.memberSearch(organizationId, search),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listOrganizationMembersContract, {
        params: { id: organizationId },
        query: {
          search: search || undefined,
          limit: MEMBER_SEARCH_PAGE_SIZE,
          offset: pageParam,
        },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: ({ pagination }) =>
      pagination.hasMore ? pagination.offset + pagination.limit : undefined,
    enabled: Boolean(organizationId) && options.enabled,
    staleTime: ORGANIZATION_MEMBER_SEARCH_STALE_TIME,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === organizationId ? previous : undefined,
  })
}

interface OrganizationWorkspaceVariables {
  organizationId: string
  workspaceId: string
}

/**
 * Refreshes the lists after a retired workspace was transferred or deleted. Its open report is
 * dropped first, rather than refetched while the page closes it.
 */
function refreshAfterRetiredWorkspace(
  queryClient: QueryClient,
  { organizationId, workspaceId }: OrganizationWorkspaceVariables
) {
  queryClient.removeQueries({
    queryKey: organizationWorkspaceKeys.retiredReport(organizationId, workspaceId),
  })
  queryClient.invalidateQueries({ queryKey: organizationWorkspaceKeys.all(organizationId) })
  queryClient.invalidateQueries({ queryKey: organizationKeys.roster(organizationId) })
  queryClient.invalidateQueries({ queryKey: workspaceKeys.all })
}

/** Hands a retired workspace to a member of the organization; it is active again. */
export function useTransferRetiredWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      workspaceId,
      userId,
    }: OrganizationWorkspaceVariables & { userId: string }) =>
      requestJson(transferRetiredWorkspaceContract, {
        params: { id: organizationId, workspaceId },
        body: { userId },
      }),
    onSuccess: (_data, variables) => refreshAfterRetiredWorkspace(queryClient, variables),
  })
}

/** Deletes a retired workspace now rather than when its retention window ends. */
export function useDeleteRetiredWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, workspaceId }: OrganizationWorkspaceVariables) =>
      requestJson(deleteRetiredWorkspaceContract, { params: { id: organizationId, workspaceId } }),
    onSuccess: (_data, variables) => refreshAfterRetiredWorkspace(queryClient, variables),
  })
}

/** Moves items out of a retired workspace into another one, all of them or none. */
export function useMoveRetiredWorkspaceItems() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      workspaceId,
      targetWorkspaceId,
      items,
      clearCredentials,
    }: OrganizationWorkspaceVariables & {
      targetWorkspaceId: string
      items: { kind: MovableRetiredItemKind; id: string }[]
      clearCredentials: boolean
    }) =>
      requestJson(moveRetiredWorkspaceItemsContract, {
        params: { id: organizationId, workspaceId },
        body: { targetWorkspaceId, items, clearCredentials },
      }),
    onSuccess: (_data, { workspaceId, targetWorkspaceId, items }) => {
      for (const id of [workspaceId, targetWorkspaceId]) {
        void invalidateWorkspaceFileReads(queryClient, id)
      }
      for (const { kind, id } of items) {
        if (kind === 'file') {
          queryClient.invalidateQueries({
            queryKey: workspaceFilesKeys.contentFile(workspaceId, id),
          })
        } else if (kind === 'knowledge_base') {
          queryClient.invalidateQueries({ queryKey: knowledgeKeys.detail(id) })
        }
      }
      queryClient.invalidateQueries({ queryKey: workspaceFilesKeys.storageInfo() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.lists() })
      queryClient.invalidateQueries({ queryKey: knowledgeKeys.searches() })
      if (items.some(({ kind }) => kind === 'table')) {
        queryClient.invalidateQueries({ queryKey: tableKeys.all })
      }
      if (items.some(({ kind }) => kind === 'workflow')) {
        for (const id of [workspaceId, targetWorkspaceId]) {
          void invalidateWorkflowLists(queryClient, id)
        }
      }
    },
    /** A refusal can mean the report is out of date too. */
    onSettled: (_data, _error, { organizationId, workspaceId }) => {
      queryClient.invalidateQueries({
        queryKey: organizationWorkspaceKeys.retiredReport(organizationId, workspaceId),
      })
    },
  })
}

/** What a retired workspace holds, counted by kind, and when it is deleted. */
export function useRetiredWorkspaceReport(organizationId: string, workspaceId: string) {
  return useQuery({
    queryKey: organizationWorkspaceKeys.retiredReport(organizationId, workspaceId),
    queryFn: ({ signal }) =>
      requestJson(getRetiredWorkspaceReportContract, {
        params: { id: organizationId, workspaceId },
        signal,
      }),
    enabled: Boolean(organizationId && workspaceId),
    staleTime: RETIRED_WORKSPACE_REPORT_STALE_TIME,
  })
}

/** One kind of item a retired workspace holds, a page at a time in name order. */
export function useRetiredWorkspaceItems(
  organizationId: string,
  workspaceId: string,
  kind: RetiredWorkspaceReportKind
) {
  return useInfiniteQuery({
    queryKey: organizationWorkspaceKeys.retiredItems(organizationId, workspaceId, kind),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listRetiredWorkspaceItemsContract, {
        params: { id: organizationId, workspaceId },
        query: { kind, limit: RETIRED_ITEMS_PAGE_SIZE, cursor: pageParam },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(organizationId && workspaceId),
    staleTime: RETIRED_WORKSPACE_REPORT_STALE_TIME,
  })
}

/** Whether the organization's owners and admins get the monthly inactive workspace report. */
export function useInactiveWorkspaceReport(organizationId: string) {
  return useQuery({
    queryKey: organizationWorkspaceKeys.inactiveReport(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getInactiveWorkspaceReportContract, { params: { id: organizationId }, signal }),
    enabled: Boolean(organizationId),
    staleTime: INACTIVE_WORKSPACE_REPORT_STALE_TIME,
  })
}

/** Turns the monthly inactive workspace report on or off. */
export function useSetInactiveWorkspaceReport() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, enabled }: { organizationId: string; enabled: boolean }) =>
      requestJson(updateInactiveWorkspaceReportContract, {
        params: { id: organizationId },
        body: { enabled },
      }),
    /** Returned, so the switch stays disabled until the refetched setting lands. */
    onSuccess: (_data, { organizationId }) =>
      queryClient.invalidateQueries({
        queryKey: organizationWorkspaceKeys.inactiveReport(organizationId),
      }),
  })
}

/** Archives a workspace from the organization's list, the same archive its own settings offer. */
export function useArchiveOrganizationWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ workspaceId }: OrganizationWorkspaceVariables) =>
      requestJson(deleteWorkspaceContract, { params: { id: workspaceId }, body: {} }),
    onSuccess: (_data, { organizationId, workspaceId }) => {
      queryClient.invalidateQueries({ queryKey: organizationWorkspaceKeys.all(organizationId) })
      queryClient.invalidateQueries({ queryKey: organizationKeys.roster(organizationId) })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(workspaceId) })
    },
  })
}
