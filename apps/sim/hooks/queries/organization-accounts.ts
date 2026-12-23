'use client'

import { useCallback } from 'react'
import { generateId } from '@sim/utils/id'
import {
  isServer,
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import type { DesktopSourceRequest } from '@/lib/api/contracts/desktop-source-connect'
import {
  type AddOrganizationAccountMcpProviderBody,
  addOrganizationAccountMcpProviderContract,
  type ConfigureOrganizationHexBody,
  configureOrganizationHexContract,
  type ConfigureOrganizationMcpBody,
  configureOrganizationMcpContract,
  disconnectPersonalOrganizationAccountContract,
  type EnsureOrganizationAccountsBody,
  ensureOrganizationAccountsContract,
  getOrganizationAccountsContract,
  getOrganizationAccountWorkspaceAccessContract,
  getOrganizationConnectionRequestPolicyContract,
  getOrganizationDatabricksSetupContract,
  getOrganizationHexSetupContract,
  getWorkspaceOrganizationAccountsContract,
  type InviteOrganizationAccountPeopleBody,
  inviteOrganizationAccountPeopleContract,
  listOrganizationAccountPeopleContract,
  listPersonalOrganizationAccountsContract,
  type OrganizationAccountPeopleQuery,
  reconnectPersonalOrganizationAccountContract,
  removeOrganizationAccountMcpProviderContract,
  type RemoveOrganizationAccountMcpProviderParams,
  resendOrganizationAccountInvitationContract,
  type ResendOrganizationAccountInvitationQuery,
  revokeOrganizationAccountEnrollmentContract,
  searchOrganizationAccountWorkspacesContract,
  type StartOrganizationAccountConnectionBody,
  startOrganizationAccountConnectionContract,
  type UpdateOrganizationAccountsBody,
  updateOrganizationAccountsContract,
  type UpdateOrganizationAccountWorkspaceAccessBody,
  updateOrganizationAccountWorkspaceAccessContract,
  type UpdateOrganizationConnectionRequestPolicyBody,
  updateOrganizationConnectionRequestPolicyContract,
} from '@/lib/api/contracts/organization-accounts'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { connectCredentialGroupInPopup } from '@/lib/credential-groups/oauth-popup'
import { isDesktopApp } from '@/lib/desktop'
import { connectDesktopSource } from '@/lib/desktop/source-connect'
import { assistantActionKeys } from '@/hooks/queries/assistant-actions'
import { clearRefusedHomeReads } from '@/hooks/queries/organization-home'
import { personalCredentialKeys } from '@/hooks/queries/personal-credentials'
import { gleanImportKeys } from '@/hooks/queries/utils/glean-import-keys'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { mcpKeys } from '@/hooks/queries/utils/mcp-keys'
import {
  ORGANIZATION_ACCOUNTS_STALE_TIME,
  organizationAccountsKeys,
} from '@/hooks/queries/utils/organization-accounts-keys'
import { organizationHomeKeys } from '@/hooks/queries/utils/organization-home-keys'
import { personalSearchIntegrationKeys } from '@/hooks/queries/utils/personal-search-integration-keys'
import { resetOrganizationSearchAccess } from '@/hooks/queries/utils/reset-organization-search-access'
import { searchSourceKeys } from '@/hooks/queries/utils/search-source-keys'
import { invalidateSelectorQueries } from '@/hooks/queries/utils/selector-keys'
import { slackSearchKeys } from '@/hooks/queries/utils/slack-search-keys'
import { useConnectionAttempts } from '@/hooks/use-connection-attempts'

/** Connections whose window looks closed. They can still finish, but hold up no other. */
const windowClosedConnections = new WeakSet<object>()

function useAccountConnectionMutation<Variables>(
  requestFor: (
    variables: Variables
  ) => Extract<DesktopSourceRequest, { kind: 'organization-account' | 'reconnect-account' }>
) {
  const client = useQueryClient()
  const { pending, isWindowClosed, begin } = useConnectionAttempts()
  const mutation = useMutation({
    mutationKey: organizationAccountsKeys.connection(),
    mutationFn: async (variables: Variables) => {
      const [connection, ...others] = client.getMutationCache().findAll({
        mutationKey: organizationAccountsKeys.connection(),
        status: 'pending',
        predicate: (candidate) => !windowClosedConnections.has(candidate),
      })
      if (others.length) {
        throw new Error('Finish or cancel your current account connection first.')
      }
      const { controller, onWindowClosedChange } = begin()
      const completionId = generateId()
      const input = requestFor(variables)
      const request =
        input.kind === 'organization-account'
          ? { ...input, body: { ...input.body, oauthCompletionId: completionId } }
          : { ...input, completionId }
      if (isDesktopApp()) {
        await connectDesktopSource(request, controller.signal)
      } else {
        await connectCredentialGroupInPopup(
          completionId,
          (signal) =>
            request.kind === 'organization-account'
              ? requestJson(startOrganizationAccountConnectionContract, {
                  params: { id: request.organizationId },
                  body: request.body,
                  signal,
                })
              : requestJson(reconnectPersonalOrganizationAccountContract, {
                  params: { credentialId: request.credentialId },
                  query: { oauthCompletionId: completionId },
                  signal,
                }),
          controller.signal,
          (isClosed) => {
            if (isClosed) windowClosedConnections.add(connection)
            onWindowClosedChange(isClosed)
          }
        )
      }
    },
    /** Not waited for once the attempt is cut short, or it would hold up the next one. */
    onSettled: () =>
      waitWithAbort(refreshConnectedAccounts(client), pending.current?.signal).catch(
        () => undefined
      ),
  })
  const { reset } = mutation
  /**
   * Ends the attempt and closes its window, and forgets it, so that the next can start at once. One
   * whose window already looks closed is only forgotten, and refreshes the lists if it connects.
   */
  const cancel = useCallback(() => {
    pending.current?.abort()
    reset()
  }, [reset])
  return { ...mutation, isPending: mutation.isPending && !isWindowClosed, cancel }
}

export function useReconnectPersonalOrganizationAccount() {
  return useAccountConnectionMutation((credentialId: string) => ({
    kind: 'reconnect-account',
    credentialId,
  }))
}

/**
 * The accounts the viewer connected for any organization, including ones they
 * have since left — the only place a former member can still see their grants.
 */
export function usePersonalOrganizationAccounts() {
  return useInfiniteQuery({
    queryKey: organizationAccountsKeys.personal(),
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listPersonalOrganizationAccountsContract, {
        query: { cursor: pageParam },
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  })
}

interface DisconnectPersonalOrganizationAccountVariables {
  credentialId: string
  organizationId: string
}

/** Disconnects an owned grant; indexing, source setup, and membership do not gate this operation. */
export function useDisconnectPersonalOrganizationAccount() {
  const queryClient = useQueryClient()
  const router = useRouter()
  return useMutation({
    mutationFn: ({ credentialId }: DisconnectPersonalOrganizationAccountVariables) =>
      requestJson(disconnectPersonalOrganizationAccountContract, {
        params: { credentialId },
      }),
    onSuccess: async (_data, { organizationId }) => {
      // The Home widgets' provider reads take up to 20s; the button doesn't wait for them.
      clearRefusedHomeReads(queryClient, organizationHomeKeys.organization(organizationId))
      void queryClient.invalidateQueries({
        queryKey: organizationHomeKeys.organization(organizationId),
      })
      await Promise.all([
        resetOrganizationSearchAccess(queryClient, organizationId),
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: personalSearchIntegrationKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
        invalidateSelectorQueries(queryClient),
        queryClient.invalidateQueries({
          queryKey: organizationAccountsKeys.detail(organizationId),
        }),
        queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.personal() }),
        queryClient.invalidateQueries({
          queryKey: gleanImportKeys.organization(organizationId),
        }),
      ])
      router.refresh()
    },
  })
}

function organizationAccountsQueryOptions(organizationId?: string) {
  return queryOptions({
    queryKey: organizationAccountsKeys.detail(organizationId),
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) => {
      if (!organizationId) throw new Error('Organization is required')
      return requestJson(getOrganizationAccountsContract, {
        params: { id: organizationId },
        signal,
      })
    },
  })
}

export function useOrganizationAccounts(organizationId?: string) {
  return useQuery({
    ...organizationAccountsQueryOptions(organizationId),
    enabled: Boolean(organizationId),
  })
}

export function useEnsureOrganizationAccounts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & EnsureOrganizationAccountsBody) =>
      requestJson(ensureOrganizationAccountsContract, { params: { id: organizationId }, body }),
    onSuccess: (_, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.detail(organizationId) }),
  })
}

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

/** Refreshes everything that lists or connects the organization's managed MCP providers. */
function invalidateOrganizationMcpProviders(queryClient: QueryClient, organizationId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.detail(organizationId) }),
    queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.workspaces() }),
    queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
    queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
    queryClient.invalidateQueries({ queryKey: gleanImportKeys.organization(organizationId) }),
    invalidateSelectorQueries(queryClient),
  ])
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
    }: { organizationId: string } & ConfigureOrganizationHexBody) =>
      requestJson(configureOrganizationHexContract, { params: { id: organizationId }, body }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationMcpProviders(queryClient, organizationId),
  })
}

export function useConfigureOrganizationMcp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & ConfigureOrganizationMcpBody) =>
      requestJson(configureOrganizationMcpContract, { params: { id: organizationId }, body }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationMcpProviders(queryClient, organizationId),
  })
}

export function useUpdateOrganizationAccounts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      groupId,
      update,
    }: {
      organizationId: string
      groupId: string
      update: UpdateOrganizationAccountsBody
    }) =>
      requestJson(updateOrganizationAccountsContract, {
        params: { id: organizationId, groupId },
        body: update,
      }),
    onSuccess: (_, { organizationId }) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: organizationAccountsKeys.detail(organizationId),
        }),
        queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.workspaces() }),
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
        invalidateSelectorQueries(queryClient),
        queryClient.invalidateQueries({
          queryKey: slackSearchKeys.organizationManifests(organizationId),
        }),
        queryClient.invalidateQueries({ queryKey: slackSearchKeys.list(organizationId) }),
      ]),
  })
}

/**
 * Everything a newly connected account changes, including what Search can now reach. The Home
 * widgets refetch without being awaited: their provider reads can take up to 20s.
 */
export async function refreshConnectedAccounts(client: ReturnType<typeof useQueryClient>) {
  clearRefusedHomeReads(client, organizationHomeKeys.all)
  void client.invalidateQueries({ queryKey: organizationHomeKeys.all })
  await Promise.all([
    client.invalidateQueries({ queryKey: organizationAccountsKeys.all }),
    client.invalidateQueries({ queryKey: assistantActionKeys.permissions() }),
    client.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
    client.invalidateQueries({ queryKey: personalSearchIntegrationKeys.lists() }),
    client.invalidateQueries({ queryKey: searchSourceKeys.lists() }),
    client.invalidateQueries({ queryKey: knowledgeKeys.searches() }),
    client.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
    client.invalidateQueries({ queryKey: gleanImportKeys.all }),
    invalidateSelectorQueries(client),
  ])
}

export function useConnectOrganizationAccount() {
  return useAccountConnectionMutation(
    ({
      organizationId,
      ...body
    }: { organizationId: string } & StartOrganizationAccountConnectionBody) => ({
      kind: 'organization-account',
      organizationId,
      body,
    })
  )
}

export function useWorkspaceOrganizationAccounts(workspaceId?: string, enabled = true) {
  return useQuery({
    queryKey: organizationAccountsKeys.workspace(workspaceId),
    enabled: Boolean(workspaceId) && enabled,
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) => {
      if (!workspaceId) throw new Error('Workspace is required')
      return requestJson(getWorkspaceOrganizationAccountsContract, {
        params: { id: workspaceId },
        signal,
      })
    },
  })
}
export function useOrganizationAccountWorkspaceAccess(organizationId: string) {
  return useQuery({
    queryKey: organizationAccountsKeys.access(organizationId),
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) =>
      requestJson(getOrganizationAccountWorkspaceAccessContract, {
        params: { id: organizationId },
        signal,
      }),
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
    }: { organizationId: string } & UpdateOrganizationAccountWorkspaceAccessBody) =>
      requestJson(updateOrganizationAccountWorkspaceAccessContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: organizationAccountsKeys.access(organizationId),
        }),
        queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.workspaces() }),
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
        invalidateSelectorQueries(queryClient),
      ]),
  })
}
export function useOrganizationConnectionRequestPolicy(organizationId: string) {
  return useQuery({
    queryKey: organizationAccountsKeys.connectionRequests(organizationId),
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    queryFn: ({ signal }) =>
      requestJson(getOrganizationConnectionRequestPolicyContract, {
        params: { id: organizationId },
        signal,
      }),
  })
}
export function useUpdateOrganizationConnectionRequestPolicy() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & UpdateOrganizationConnectionRequestPolicyBody) =>
      requestJson(updateOrganizationConnectionRequestPolicyContract, {
        params: { id: organizationId },
        body,
      }),
    /** Also after a refused save, so a stale-revision conflict picks up the current revision. */
    onSettled: (_data, _error, { organizationId }) =>
      queryClient.invalidateQueries({
        queryKey: organizationAccountsKeys.connectionRequests(organizationId),
      }),
  })
}
export function useOrganizationAccountPeople(
  organizationId: string,
  search?: OrganizationAccountPeopleQuery['search'],
  options?: { enabled?: boolean; optionId?: OrganizationAccountPeopleQuery['optionId'] }
) {
  const normalizedSearch = search?.trim() || undefined
  return useInfiniteQuery({
    queryKey: organizationAccountsKeys.peopleList(
      organizationId,
      normalizedSearch,
      options?.optionId
    ),
    enabled: Boolean(organizationId) && (options?.enabled ?? true),
    staleTime: ORGANIZATION_ACCOUNTS_STALE_TIME,
    retry: (failureCount, error) =>
      !isServer &&
      failureCount < 1 &&
      (!isApiClientError(error) ||
        error.status === 408 ||
        error.status === 429 ||
        error.status >= 500),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) =>
      requestJson(listOrganizationAccountPeopleContract, {
        params: { id: organizationId },
        query: {
          limit: 50,
          cursor: pageParam,
          search: normalizedSearch,
          ...(options?.optionId ? { optionId: options.optionId } : {}),
        },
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
    }: { organizationId: string } & InviteOrganizationAccountPeopleBody) =>
      requestJson(inviteOrganizationAccountPeopleContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.people(organizationId) }),
  })
}
export function useResendOrganizationAccountInvitation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      enrollmentId,
      ...query
    }: {
      organizationId: string
      enrollmentId: string
    } & ResendOrganizationAccountInvitationQuery) =>
      requestJson(resendOrganizationAccountInvitationContract, {
        params: { id: organizationId, enrollmentId },
        query,
      }),
    onSuccess: (_, { organizationId }) =>
      queryClient.invalidateQueries({ queryKey: organizationAccountsKeys.people(organizationId) }),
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
        queryClient.invalidateQueries({ queryKey: personalCredentialKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalog() }),
        invalidateSelectorQueries(queryClient),
        queryClient.invalidateQueries({
          queryKey: organizationAccountsKeys.detail(organizationId),
        }),
      ]),
  })
}
export function useAddOrganizationAccountMcpProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      ...body
    }: { organizationId: string } & AddOrganizationAccountMcpProviderBody) =>
      requestJson(addOrganizationAccountMcpProviderContract, {
        params: { id: organizationId },
        body,
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationMcpProviders(queryClient, organizationId),
  })
}
export function useRemoveOrganizationAccountMcpProvider() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({
      organizationId,
      connectorId,
    }: { organizationId: string } & Pick<
      RemoveOrganizationAccountMcpProviderParams,
      'connectorId'
    >) =>
      requestJson(removeOrganizationAccountMcpProviderContract, {
        params: { id: organizationId, connectorId },
      }),
    onSuccess: (_, { organizationId }) =>
      invalidateOrganizationMcpProviders(queryClient, organizationId),
  })
}
