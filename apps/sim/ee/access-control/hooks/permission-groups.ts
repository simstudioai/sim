'use client'

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type CreatePermissionGroupBody,
  createPermissionGroupContract,
  deletePermissionGroupContract,
  listOrganizationWorkspacesContract,
  listPermissionGroupsContract,
  type PermissionGroup,
  type PermissionGroupWorkspaceRef,
  type UpdatePermissionGroupBody,
  updatePermissionGroupContract,
} from '@/lib/api/contracts/permission-groups'
import { invalidateAccessViews } from '@/hooks/queries/utils/access-grant-keys'
import { accessRequestKeys } from '@/hooks/queries/utils/access-request-keys'
import {
  PERMISSION_GROUPS_STALE_TIME,
  permissionGroupKeys,
} from '@/hooks/queries/utils/permission-group-keys'
import { shouldRetrySettingsRead } from '@/hooks/queries/utils/settings-read-retry'

export type { PermissionGroup, PermissionGroupWorkspaceRef }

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
      // `all` is the prefix of every key in the factory (list/userConfig/orgWorkspaces),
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
