'use client'

import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  addAccessGrantMembersContract,
  createAccessGrantContract,
  deleteAccessGrantContract,
  getAccessGrantContract,
  listAccessGrantsContract,
  listAccessItemHoldersContract,
  readEffectiveAccessContract,
  removeAccessGrantMemberContract,
  updateAccessGrantContract,
} from '@/lib/api/contracts/access-grants'
import type { ContractBodyInput, ContractJsonResponse } from '@/lib/api/contracts/types'
import { ACCESS_GRANTS_STALE_TIME, accessGrantKeys } from '@/hooks/queries/utils/access-grant-keys'
import { accessRequestKeys } from '@/hooks/queries/utils/access-request-keys'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'

export type AccessGrant = ContractJsonResponse<typeof listAccessGrantsContract>['grants'][number]
type AccessGrantWithImpact = ContractJsonResponse<typeof getAccessGrantContract>
export type AccessGrantDetail = AccessGrantWithImpact['grant']
type CreateAccessGrantBody = ContractBodyInput<typeof createAccessGrantContract>
type UpdateAccessGrantBody = ContractBodyInput<typeof updateAccessGrantContract>

/** The organization's shared grants, or with `personalUserId` that member's personal grants. */
export function useAccessGrants(organizationId: string, personalUserId?: string) {
  return useQuery({
    queryKey: accessGrantKeys.list(organizationId, personalUserId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listAccessGrantsContract, {
        params: { id: organizationId },
        query: personalUserId ? { personalUserId } : {},
        signal,
      })
      return data.grants
    },
    enabled: Boolean(organizationId),
    staleTime: ACCESS_GRANTS_STALE_TIME,
  })
}

export function useAccessGrant(organizationId: string, grantId: string | null) {
  return useQuery({
    queryKey: accessGrantKeys.detail(organizationId, grantId ?? ''),
    queryFn: ({ signal }) =>
      requestJson(getAccessGrantContract, {
        params: { id: organizationId, grantId: grantId ?? '' },
        query: {},
        signal,
      }),
    enabled: Boolean(organizationId) && Boolean(grantId),
    staleTime: ACCESS_GRANTS_STALE_TIME,
  })
}

/** Every setting a member has at a place (outside workspaces when `workspaceId` is null), and why. */
export function useEffectiveAccess(
  organizationId: string,
  userId: string,
  workspaceId: string | null
) {
  return useQuery({
    queryKey: accessGrantKeys.effectiveAccess(organizationId, userId, workspaceId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(readEffectiveAccessContract, {
        params: { id: organizationId },
        query: { userId, workspaceId: workspaceId ?? undefined },
        signal,
      })
      return data.access
    },
    enabled: Boolean(organizationId),
    staleTime: ACCESS_GRANTS_STALE_TIME,
  })
}

/** The groups and grants that decide one item at a place, and who the grants name. */
export function useAccessItemHolders(
  organizationId: string,
  item: string,
  workspaceId: string | null
) {
  return useQuery({
    queryKey: accessGrantKeys.holders(organizationId, item, workspaceId),
    queryFn: async ({ signal }) => {
      const data = await requestJson(listAccessItemHoldersContract, {
        params: { id: organizationId },
        query: { item, workspaceId: workspaceId ?? undefined },
        signal,
      })
      return data.holders
    },
    enabled: Boolean(organizationId),
    staleTime: ACCESS_GRANTS_STALE_TIME,
  })
}

/**
 * A grant change moves what people can use and request, so it refreshes every grant read, every
 * member's resolved config, and request discovery and previews.
 */
function invalidateAfterGrantChange(queryClient: QueryClient, organizationId: string) {
  void queryClient.invalidateQueries({
    queryKey: accessGrantKeys.organizationLists(organizationId),
  })
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.effectiveAccesses() })
  void queryClient.invalidateQueries({ queryKey: accessGrantKeys.holderLists() })
  void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.userConfigs() })
  void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
  void queryClient.invalidateQueries({
    queryKey: accessRequestKeys.organizationDetails(organizationId),
  })
}

/**
 * After a write that returns the grant: store it as the grant's detail, which needs no refetch,
 * and refresh everything the change moves.
 */
function grantWritten(queryClient: QueryClient) {
  return (data: AccessGrantWithImpact, { organizationId }: { organizationId: string }) => {
    queryClient.setQueryData(accessGrantKeys.detail(organizationId, data.grant.id), data)
    invalidateAfterGrantChange(queryClient, organizationId)
  }
}

export function useCreateAccessGrant() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string
      body: CreateAccessGrantBody
    }) => requestJson(createAccessGrantContract, { params: { id: organizationId }, body }),
    onSuccess: grantWritten(queryClient),
  })
}

interface GrantVariables {
  organizationId: string
  grantId: string
}

export function useUpdateAccessGrant() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      grantId,
      body,
    }: GrantVariables & { body: UpdateAccessGrantBody }) =>
      requestJson(updateAccessGrantContract, { params: { id: organizationId, grantId }, body }),
    onSuccess: grantWritten(queryClient),
  })
}

export function useDeleteAccessGrant() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, grantId }: GrantVariables) =>
      requestJson(deleteAccessGrantContract, { params: { id: organizationId, grantId } }),
    onSuccess: (_data, { organizationId }) =>
      invalidateAfterGrantChange(queryClient, organizationId),
  })
}

export function useAddAccessGrantMembers() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      grantId,
      members,
    }: GrantVariables & { members: { userId: string; endsAt: string | null }[] }) =>
      requestJson(addAccessGrantMembersContract, {
        params: { id: organizationId, grantId },
        body: { members },
      }),
    onSuccess: grantWritten(queryClient),
  })
}

export function useRemoveAccessGrantMember() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, grantId, userId }: GrantVariables & { userId: string }) =>
      requestJson(removeAccessGrantMemberContract, {
        params: { id: organizationId, grantId, userId },
      }),
    onSuccess: grantWritten(queryClient),
  })
}
