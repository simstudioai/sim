'use client'

import {
  type QueryClient,
  replaceEqualDeep,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  type AccessRequestRecord,
  type AccessRequestScope,
  type AccessRequestStatus,
  type CreateAccessRequestBody,
  cancelAccessRequestContract,
  createAccessRequestContract,
  type DiscoverAccessRequestsQuery,
  discoverAccessRequestsContract,
  getAccessRequestSettingsContract,
  listMyAccessRequestsContract,
  listOrganizationAccessRequestsContract,
  previewAccessRequestContract,
  type ResolveAccessRequestBody,
  resolveAccessRequestContract,
  updateAccessRequestSettingsContract,
} from '@/lib/api/contracts/access-requests'
import type {
  WorkspaceCreditAvailability,
  WorkspaceUsageGate,
} from '@/lib/api/contracts/workspaces'
import { isAdminRaisedScope } from '@/lib/billing/limit-scope'
import { ACCESS_REQUEST_LIST_PAGE_SIZE } from '@/ee/access-requests/lib/constants'
import {
  ACCESS_REQUESTS_STALE_TIME,
  accessRequestKeys,
} from '@/hooks/queries/utils/access-request-keys'
import { invalidateWorkspaceUsage } from '@/hooks/queries/utils/invalidate-usage'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'
import { workspaceBudgetKeys } from '@/hooks/queries/utils/workspace-budget-keys'
import { workspaceUsageKeys } from '@/hooks/queries/utils/workspace-usage-keys'

/**
 * No push channel carries an admin's decision or a direct permission-group edit, so reads poll.
 * While a request is pending its outcome reaches the requester within one fast poll; otherwise
 * access changes only through an admin's direct edit, which a slow poll and a refetch on focus
 * pick up. A page behind `PermissionAccessBoundary` polls the permission config every 30 s, and a
 * change there refreshes discovery at once, so gated content still sees a revocation within one
 * poll.
 */
const PENDING_REQUEST_POLL_INTERVAL = 30_000
const IDLE_DISCOVERY_POLL_INTERVAL = 5 * 60_000

/** A workspace's budget reports its pending budget request, so every change to one refreshes it. */
function invalidateBudgetOfRequest(queryClient: QueryClient, request: AccessRequestRecord) {
  if (request.target.kind === 'workspace_usage_limit')
    void queryClient.invalidateQueries({ queryKey: workspaceBudgetKeys.details() })
}
export const ACCESS_REQUEST_PAGE_SIZE = ACCESS_REQUEST_LIST_PAGE_SIZE

export function useDiscoverAccessRequests(query: DiscoverAccessRequestsQuery, enabled = true) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: accessRequestKeys.discovery(query),
    queryFn: async ({ signal }) => {
      const previous = queryClient.getQueryData(accessRequestKeys.discovery(query))
      const result = await requestJson(discoverAccessRequestsContract, { query, signal })
      if (query.kind === 'workspace') {
        // Each discovery read doubles as the permission config's slow refresh for the fields
        // discovery does not report; a change in discovery means the config changed now. Neither
        // side cancels the other's read in flight, which would revert it and bounce forever.
        const configKey = permissionGroupKeys.userConfig(query.workspaceId)
        if (previous && replaceEqualDeep(previous, result) !== previous) {
          void queryClient.invalidateQueries(
            { queryKey: configKey, exact: true },
            { cancelRefetch: false }
          )
        } else {
          void queryClient.refetchQueries(
            { queryKey: configKey, exact: true, type: 'active', stale: true },
            { cancelRefetch: false }
          )
        }
        const usageKey = workspaceUsageKeys.gate(query.workspaceId)
        const usage = queryClient.getQueryData<WorkspaceUsageGate>(usageKey)
        if (usage?.isExceeded && isAdminRaisedScope(usage.scope)) {
          void queryClient.refetchQueries(
            { queryKey: usageKey, exact: true, type: 'active', stale: true },
            { cancelRefetch: false }
          )
        }
        const creditKey = workspaceUsageKeys.creditAvailability(query.workspaceId)
        const credit = queryClient.getQueryData<WorkspaceCreditAvailability>(creditKey)
        if (isAdminRaisedScope(credit?.scope)) {
          void queryClient.refetchQueries(
            { queryKey: creditKey, exact: true, type: 'active', stale: true },
            { cancelRefetch: false }
          )
        }
      }
      return result
    },
    enabled:
      Boolean(query.kind === 'workspace' ? query.workspaceId : query.organizationId) && enabled,
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state: { data } }) => {
      if (data?.organizationId === null) return false
      return data?.entries.some((entry) => entry.pendingRequestId)
        ? PENDING_REQUEST_POLL_INTERVAL
        : IDLE_DISCOVERY_POLL_INTERVAL
    },
  })
}

export function useMyAccessRequests(
  scope: AccessRequestScope,
  offset = 0,
  requestId?: string,
  enabled = true
) {
  return useQuery({
    queryKey: accessRequestKeys.mine(scope, offset, requestId),
    queryFn: ({ signal }) =>
      requestJson(listMyAccessRequestsContract, {
        query: {
          ...scope,
          offset,
          limit: ACCESS_REQUEST_PAGE_SIZE,
          ...(requestId ? { requestId } : {}),
        },
        signal,
      }),
    enabled:
      Boolean(scope.kind === 'workspace' ? scope.workspaceId : scope.organizationId) && enabled,
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state: { data } }) =>
      data?.requests.some((request) => request.status === 'pending')
        ? PENDING_REQUEST_POLL_INTERVAL
        : false,
  })
}

export function useOrganizationAccessRequests(
  organizationId: string,
  offset = 0,
  status: AccessRequestStatus | 'all' = 'pending',
  search = ''
) {
  return useQuery({
    queryKey: accessRequestKeys.organization(organizationId, offset, status, search),
    queryFn: ({ signal }) =>
      requestJson(listOrganizationAccessRequestsContract, {
        params: { id: organizationId },
        query: {
          offset,
          limit: ACCESS_REQUEST_PAGE_SIZE,
          ...(status === 'all' ? {} : { status }),
          ...(search ? { search } : {}),
        },
        signal,
      }),
    enabled: Boolean(organizationId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: PENDING_REQUEST_POLL_INTERVAL,
  })
}

export function useAccessRequestPreview(organizationId: string, requestId: string) {
  return useQuery({
    queryKey: accessRequestKeys.preview(organizationId, requestId),
    queryFn: ({ signal }) =>
      requestJson(previewAccessRequestContract, {
        params: { id: organizationId, requestId },
        signal,
      }),
    enabled: Boolean(organizationId && requestId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
  })
}

export function useCreateAccessRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateAccessRequestBody) =>
      requestJson(createAccessRequestContract, { body }),
    onSuccess: ({ request }) => {
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      invalidateBudgetOfRequest(queryClient, request)
    },
  })
}

interface CancelAccessRequestVariables {
  scope: AccessRequestScope
  requestId: string
}

export function useCancelAccessRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ scope, requestId }: CancelAccessRequestVariables) =>
      requestJson(cancelAccessRequestContract, { params: { requestId }, body: { scope } }),
    onSuccess: ({ request }) => {
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.details() })
      invalidateBudgetOfRequest(queryClient, request)
    },
  })
}

interface ResolveAccessRequestVariables {
  organizationId: string
  requestId: string
  body: ResolveAccessRequestBody
}

export function useResolveAccessRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ organizationId, requestId, body }: ResolveAccessRequestVariables) =>
      requestJson(resolveAccessRequestContract, {
        params: { id: organizationId, requestId },
        body,
      }),
    onError: (_error, { organizationId, requestId }) => {
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.preview(organizationId, requestId),
      })
    },
    onSuccess: ({ request }) => {
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.details() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      invalidateBudgetOfRequest(queryClient, request)
      if (request.status !== 'fulfilled') return
      const { kind } = request.target
      if (kind === 'usage_limit' || kind === 'workspace_usage_limit') {
        void invalidateWorkspaceUsage(queryClient)
        if (kind === 'usage_limit')
          void queryClient.invalidateQueries({
            queryKey: organizationKeys.memberUsageLimit(
              request.organizationId,
              request.requester.id
            ),
          })
      } else {
        void queryClient.invalidateQueries({ queryKey: permissionGroupKeys.all })
      }
    },
  })
}

export function useAccessRequestSettings(organizationId: string) {
  return useQuery({
    queryKey: accessRequestKeys.settings(organizationId),
    queryFn: ({ signal }) =>
      requestJson(getAccessRequestSettingsContract, { params: { id: organizationId }, signal }),
    enabled: Boolean(organizationId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
  })
}

export function useUpdateAccessRequestSettings(organizationId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (allowRequests: boolean) =>
      requestJson(updateAccessRequestSettingsContract, {
        params: { id: organizationId },
        body: { allowRequests },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.settings(organizationId) })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.discoveries() })
      void queryClient.invalidateQueries({
        queryKey: accessRequestKeys.organizationDetails(organizationId),
      })
    },
  })
}
