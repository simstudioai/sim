'use client'

import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  type BulkAddPermissionGroupMembersBody,
  bulkAddPermissionGroupMembersContract,
  type CreatePermissionGroupBody,
  createPermissionGroupContract,
  deletePermissionGroupContract,
  getUserPermissionConfigContract,
  listOrganizationWorkspacesContract,
  listPermissionGroupMembersContract,
  listPermissionGroupsContract,
  type PermissionGroup,
  type PermissionGroupMember,
  type PermissionGroupWorkspaceRef,
  removePermissionGroupMemberContract,
  type RemovePermissionGroupMemberQuery,
  type UpdatePermissionGroupBody,
  updatePermissionGroupContract,
  type UserPermissionConfig,
} from '@/lib/api/contracts/permission-groups'
import type { ContractJsonResponse } from '@/lib/api/contracts/types'
import { invalidateAccessViews } from '@/hooks/queries/utils/access-grant-keys'
import { accessRequestKeys } from '@/hooks/queries/utils/access-request-keys'
import {
  PERMISSION_GROUP_MEMBERS_STALE_TIME,
  PERMISSION_GROUPS_STALE_TIME,
  permissionGroupKeys,
} from '@/hooks/queries/utils/permission-group-keys'
import { shouldRetrySettingsRead } from '@/hooks/queries/utils/settings-read-retry'

export type {
  PermissionGroup,
  PermissionGroupMember,
  PermissionGroupWorkspaceRef,
  UserPermissionConfig,
}

export interface PermissionGroupList {
  groups: PermissionGroup[]
  /** Config keys of features this organization is not offered. */
  unavailableFeatures: string[]
}

export function usePermissionGroups(organizationId?: string, enabled = true) {
  return useQuery<PermissionGroupList>({
    queryKey: permissionGroupKeys.list(organizationId),
    queryFn: async ({ signal }) => {
      if (!organizationId) return { groups: [], unavailableFeatures: [] }
      const data = await requestJson(listPermissionGroupsContract, {
        params: { id: organizationId },
        signal,
      })
      return {
        groups: data.permissionGroups ?? [],
        unavailableFeatures: data.unavailableFeatures ?? [],
      }
    },
    enabled: Boolean(organizationId) && enabled,
    staleTime: PERMISSION_GROUPS_STALE_TIME,
    retry: shouldRetrySettingsRead,
    retryOnMount: true,
  })
}

const GROUP_MEMBERS_PAGE_SIZE = 50

type PermissionGroupMemberPages = InfiniteData<
  ContractJsonResponse<typeof listPermissionGroupMembersContract>,
  string | undefined
>

/** Every loaded page's members as one list, beside the pages the paging state reads. */
function selectGroupMembers(data: PermissionGroupMemberPages) {
  return { ...data, members: data.pages.flatMap((page) => page.members ?? []) }
}

/**
 * A permission group's members in the order they were added, a page at a time, filtered on the
 * server by name or email. A new search keeps the current rows on screen until it answers. Pass
 * `enabled: false` while the list is not on screen.
 */
export function usePermissionGroupMembers(
  organizationId: string,
  permissionGroupId: string,
  search: string,
  { enabled }: { enabled: boolean }
) {
  return useInfiniteQuery({
    queryKey: permissionGroupKeys.memberList(organizationId, permissionGroupId, search),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listPermissionGroupMembersContract, {
        params: { id: organizationId, groupId: permissionGroupId },
        query: { search: search || undefined, limit: GROUP_MEMBERS_PAGE_SIZE, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    select: selectGroupMembers,
    enabled: Boolean(organizationId) && Boolean(permissionGroupId) && enabled,
    staleTime: PERMISSION_GROUP_MEMBERS_STALE_TIME,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === organizationId &&
      previousQuery.queryKey[3] === permissionGroupId
        ? previous
        : undefined,
  })
}

/**
 * One of the organization's workspaces by id, archived ones included, or `null` when the
 * organization has no such workspace. Reads that workspace alone, never the organization's list.
 */
export function useOrganizationWorkspace(organizationId: string, workspaceId: string | null) {
  return useQuery<PermissionGroupWorkspaceRef | null>({
    queryKey: permissionGroupKeys.orgWorkspace(organizationId, workspaceId ?? ''),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listOrganizationWorkspacesContract, {
        params: { id: organizationId },
        query: { ids: workspaceId ? [workspaceId] : [] },
        signal,
      })
      // A server that predates `ids` ignores it and returns every workspace.
      return data.workspaces.find((entry) => entry.id === workspaceId) ?? null
    },
    enabled: Boolean(organizationId) && Boolean(workspaceId),
    staleTime: PERMISSION_GROUPS_STALE_TIME,
  })
}

/**
 * The organization's workspaces with these ids, archived ones included, in the order given; an id
 * the organization no longer holds is left out. At most 100 ids, as a grant or place names.
 */
export function useOrganizationWorkspacesByIds(
  organizationId: string,
  workspaceIds: readonly string[]
) {
  return useQuery<PermissionGroupWorkspaceRef[]>({
    queryKey: permissionGroupKeys.orgWorkspacesByIds(organizationId, workspaceIds),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listOrganizationWorkspacesContract, {
        params: { id: organizationId },
        query: { ids: [...workspaceIds] },
        signal,
      })
      const byId = new Map(data.workspaces.map((workspace) => [workspace.id, workspace]))
      return workspaceIds.flatMap((id) => byId.get(id) ?? [])
    },
    enabled: Boolean(organizationId) && workspaceIds.length > 0,
    staleTime: PERMISSION_GROUPS_STALE_TIME,
  })
}

/** Workspaces per page of the permission-group workspace picker. */
const WORKSPACE_PICKER_PAGE_SIZE = 50

/**
 * Pages of the organization's live workspaces whose name matches `search`, for the
 * permission-group workspace picker. Pass `enabled: false` while the picker is closed so it
 * reads only once opened.
 */
export function useOrganizationWorkspacePicker(
  organizationId: string,
  search: string,
  { enabled }: { enabled: boolean }
) {
  return useInfiniteQuery({
    queryKey: permissionGroupKeys.orgWorkspaceSearch(organizationId, search),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listOrganizationWorkspacesContract, {
        params: { id: organizationId },
        query: {
          search: search || undefined,
          limit: WORKSPACE_PICKER_PAGE_SIZE,
          cursor: pageParam,
          includeArchived: false,
        },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: Boolean(organizationId) && enabled,
    staleTime: PERMISSION_GROUPS_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

/**
 * How many times a failed policy read is retried before the UI is left with no
 * answer, and the app default this raises it from.
 *
 * Consumers of this query fail CLOSED — the API-keys page withholds the create
 * button until the read succeeds, because offering a key type the server would
 * refuse is the only failure worth avoiding. That makes an unanswered question
 * a withheld capability, and the client's default query options give it no way
 * back: `retry: 1` on the web, `retryOnMount: false`, and `refetchOnWindowFocus`
 * off outside the desktop app. One transient failure would otherwise disable
 * the button for the rest of the session with nothing to say why.
 *
 * The read is a small, idempotent, cacheable GET, so retrying it is close to
 * free — cheap enough to justify self-healing rather than a page reload.
 */
const USER_PERMISSION_CONFIG_RETRIES = 3

/**
 * A refusal will not heal by asking again: the caller's session or membership
 * is what the server disagrees with, and three more requests spend latency to
 * arrive at the same 4xx. Only a transport failure or a 5xx is worth a retry.
 *
 * Stated as "a 5xx and nothing else" rather than "not a 4xx". `requestJson`
 * raises an `ApiClientError` carrying the response status for a body that fails
 * contract validation too, and that status is a `200` — deterministic, and
 * outside the 4xx band the narrower test would have let through.
 */
function retryUserPermissionConfig(failureCount: number, error: Error): boolean {
  if (isApiClientError(error) && (error.status < 500 || error.status >= 600)) return false
  return failureCount < USER_PERMISSION_CONFIG_RETRIES
}

export function useUserPermissionConfig(
  workspaceId?: string,
  options?: { refetchInterval?: number | false; refetchOnWindowFocus?: boolean }
) {
  return useQuery<UserPermissionConfig>({
    ...options,
    queryKey: permissionGroupKeys.userConfig(workspaceId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(getUserPermissionConfigContract, {
        query: { workspaceId: workspaceId ?? '' },
        signal,
      })
      return data
    },
    enabled: Boolean(workspaceId),
    staleTime: PERMISSION_GROUPS_STALE_TIME,
    retry: retryUserPermissionConfig,
    /**
     * The self-heal. Without it a query left in error stays there for the life
     * of the browser session, because nothing else remounts it back to life:
     * `refetchOnWindowFocus` is off on the web, and the settings modal
     * unmounting and reopening is exactly the moment a user retries by hand.
     */
    retryOnMount: true,
  })
}

type CreatePermissionGroupVariables = CreatePermissionGroupBody & { organizationId: string }

export function useCreatePermissionGroup() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ organizationId, ...data }: CreatePermissionGroupVariables) => {
      return requestJson(createPermissionGroupContract, {
        params: { id: organizationId },
        body: data,
      })
    },
    onSettled: (_data, _error, { organizationId }) => {
      void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      invalidateAccessViews(queryClient)
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}

type UpdatePermissionGroupVariables = UpdatePermissionGroupBody & {
  id: string
  organizationId: string
}

export function useUpdatePermissionGroup() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ id, organizationId, ...data }: UpdatePermissionGroupVariables) => {
      return requestJson(updatePermissionGroupContract, {
        params: { id: organizationId, groupId: id },
        body: data,
      })
    },
    onSettled: (_data, _error, { organizationId }) => {
      // `all` is the prefix of every key in the factory (list/detail/members/userConfig),
      // so a single invalidation covers them — including the workspace-keyed userConfig
      // entries a mutation that only knows organizationId cannot target directly.
      void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      invalidateAccessViews(queryClient)
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}

interface DeletePermissionGroupVariables {
  permissionGroupId: string
  organizationId: string
}

export function useDeletePermissionGroup() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ permissionGroupId, organizationId }: DeletePermissionGroupVariables) => {
      return requestJson(deletePermissionGroupContract, {
        params: { id: organizationId, groupId: permissionGroupId },
      })
    },
    onSettled: (_data, _error, { organizationId }) => {
      void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      invalidateAccessViews(queryClient)
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}

type RemovePermissionGroupMemberVariables = RemovePermissionGroupMemberQuery & {
  organizationId: string
  permissionGroupId: string
}

export function useRemovePermissionGroupMember() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: RemovePermissionGroupMemberVariables) => {
      return requestJson(removePermissionGroupMemberContract, {
        params: { id: data.organizationId, groupId: data.permissionGroupId },
        query: { memberId: data.memberId },
      })
    },
    onSettled: (_data, _error, { organizationId }) => {
      void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      invalidateAccessViews(queryClient)
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}

type BulkAddPermissionGroupMembersVariables = BulkAddPermissionGroupMembersBody & {
  organizationId: string
  permissionGroupId: string
}

export function useBulkAddPermissionGroupMembers() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      organizationId,
      permissionGroupId,
      ...data
    }: BulkAddPermissionGroupMembersVariables) => {
      return requestJson(bulkAddPermissionGroupMembersContract, {
        params: { id: organizationId, groupId: permissionGroupId },
        body: data,
      })
    },
    onSettled: (_data, _error, { organizationId }) => {
      void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      invalidateAccessViews(queryClient)
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}
