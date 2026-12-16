'use client'

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
  transferRetiredWorkspaceContract,
} from '@/lib/api/contracts/retired-workspaces'
import { deleteWorkspaceContract } from '@/lib/api/contracts/workspaces'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { organizationWorkspaceKeys } from '@/hooks/queries/utils/organization-workspace-keys'
import { workspaceKeys } from '@/hooks/queries/utils/workspace-keys'

const ORGANIZATION_WORKSPACE_DIRECTORY_STALE_TIME = 30 * 1000
const ORGANIZATION_MEMBER_SEARCH_STALE_TIME = 30 * 1000
const INACTIVE_WORKSPACE_REPORT_STALE_TIME = 60 * 1000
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
    onSuccess: (_data, { organizationId }) => {
      queryClient.invalidateQueries({ queryKey: organizationWorkspaceKeys.all(organizationId) })
      queryClient.invalidateQueries({ queryKey: organizationKeys.roster(organizationId) })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all })
    },
  })
}

/** Deletes a retired workspace now rather than when its retention window ends. */
export function useDeleteRetiredWorkspace() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, workspaceId }: OrganizationWorkspaceVariables) =>
      requestJson(deleteRetiredWorkspaceContract, { params: { id: organizationId, workspaceId } }),
    onSuccess: (_data, { organizationId }) => {
      queryClient.invalidateQueries({ queryKey: organizationWorkspaceKeys.all(organizationId) })
      queryClient.invalidateQueries({ queryKey: organizationKeys.roster(organizationId) })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.all })
    },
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
