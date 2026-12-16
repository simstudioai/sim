'use client'

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type {
  ContractBodyInput,
  ContractParamsInput,
  ContractQueryInput,
} from '@/lib/api/contracts'
import {
  addOrganizationAccountMcpProviderContract,
  configureOrganizationHexContract,
  configureOrganizationMcpContract,
  getOrganizationDatabricksSetupContract,
  getOrganizationHexSetupContract,
  inviteOrganizationAccountPeopleContract,
  listOrganizationAccountPeopleContract,
  removeOrganizationAccountMcpProviderContract,
  resendOrganizationAccountInvitationContract,
  revokeOrganizationAccountEnrollmentContract,
  searchOrganizationAccountWorkspacesContract,
  updateOrganizationAccountWorkspaceAccessContract,
} from '@/lib/api/contracts/organization-accounts'
import { invalidateOrganizationAccounts } from '@/hooks/queries/organization-accounts'
import {
  ORGANIZATION_ACCOUNTS_STALE_TIME,
  organizationAccountsKeys,
} from '@/hooks/queries/utils/organization-accounts-keys'
import { resetOrganizationSearchAccess } from '@/hooks/queries/utils/reset-organization-search-access'

/**
 * An organization's credential-group administration: its managed MCP connectors, Databricks and
 * Hex configuration, workspace access and the people asked to connect accounts.
 */

export function useOrganizationDatabricksSetup(organizationId: string, enabled: boolean) {
  return useQuery({
    queryKey: organizationAccountsKeys.databricks(organizationId),
    enabled,
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) =>
      requestJson(getOrganizationDatabricksSetupContract, {
        params: { id: organizationId },
        signal,
      }),
  })
}

export function useConfigureOrganizationMcp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ContractBodyInput<typeof configureOrganizationMcpContract>) =>
      requestJson(configureOrganizationMcpContract, { params: { id: organizationId }, body }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}

export function useOrganizationHexSetup(organizationId: string, enabled: boolean) {
  return useQuery({
    queryKey: organizationAccountsKeys.hex(organizationId),
    enabled,
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) =>
      requestJson(getOrganizationHexSetupContract, { params: { id: organizationId }, signal }),
  })
}

export function useConfigureOrganizationHex() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ContractBodyInput<typeof configureOrganizationHexContract>) =>
      requestJson(configureOrganizationHexContract, { params: { id: organizationId }, body }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}

/**
 * Active workspaces without access whose name matches `search`, for the Add workspace picker.
 * Pass `enabled: false` while the picker is closed so it searches only once opened.
 */
export function useOrganizationAccountWorkspaceSearch(
  organizationId: string,
  search: string,
  { enabled }: { enabled: boolean }
) {
  return useQuery({
    queryKey: organizationAccountsKeys.accessWorkspaceSearch(organizationId, search),
    enabled: Boolean(organizationId) && enabled,
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      requestJson(searchOrganizationAccountWorkspacesContract, {
        params: { id: organizationId },
        query: { search },
        signal,
      }),
  })
}

export function useUpdateOrganizationAccountWorkspaceAccess() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ContractBodyInput<
      typeof updateOrganizationAccountWorkspaceAccessContract
    >) =>
      requestJson(updateOrganizationAccountWorkspaceAccessContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}

/**
 * The people asked to connect accounts, a page at a time, matching `search`. The section's server
 * read seeds the first page under the same key.
 */
export function useOrganizationAccountPeople(
  organizationId: string,
  search: string,
  enabled: boolean
) {
  return useInfiniteQuery({
    queryKey: organizationAccountsKeys.people(organizationId, search),
    enabled,
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    placeholderData: keepPreviousData,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      requestJson(listOrganizationAccountPeopleContract, {
        params: { id: organizationId },
        query: { search: search || undefined, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
}

export function useInviteOrganizationAccountPeople() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ContractBodyInput<
      typeof inviteOrganizationAccountPeopleContract
    >) =>
      requestJson(inviteOrganizationAccountPeopleContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}

export function useResendOrganizationAccountInvitation() {
  return useMutation({
    mutationFn: ({
      organizationId,
      enrollmentId,
      ...query
    }: {
      organizationId: string
      enrollmentId: string
    } & ContractQueryInput<typeof resendOrganizationAccountInvitationContract>) =>
      requestJson(resendOrganizationAccountInvitationContract, {
        params: { id: organizationId, enrollmentId },
        query,
      }),
  })
}

export function useRevokeOrganizationAccountEnrollment() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      enrollmentId,
    }: {
      organizationId: string
      enrollmentId: string
    }) =>
      requestJson(revokeOrganizationAccountEnrollmentContract, {
        params: { id: organizationId, enrollmentId },
      }),
    onSuccess: (_, { organizationId }) =>
      Promise.all([
        resetOrganizationSearchAccess(queryClient, organizationId),
        invalidateOrganizationAccounts(queryClient, organizationId),
      ]),
  })
}

export function useAddOrganizationAccountMcpProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ContractBodyInput<
      typeof addOrganizationAccountMcpProviderContract
    >) =>
      requestJson(addOrganizationAccountMcpProviderContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}

export function useRemoveOrganizationAccountMcpProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      connectorId,
    }: { organizationId: string } & Pick<
      ContractParamsInput<typeof removeOrganizationAccountMcpProviderContract>,
      'connectorId'
    >) =>
      requestJson(removeOrganizationAccountMcpProviderContract, {
        params: { id: organizationId, connectorId },
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationAccounts(queryClient, organizationId),
  })
}
