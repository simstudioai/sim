'use client'

import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  ACCESS_REQUEST_LIST_PAGE_SIZE,
  ACCESS_REQUEST_MAX_OFFSET,
} from '@/lib/access-requests/constants'
import type {
  AccessRequestApplyOutcome,
  AccessRequestGrantPlace,
} from '@/lib/access-requests/schemas'
import { requestJson } from '@/lib/api/client/request'
import {
  type AccessRequestRecord,
  type AccessRequestScope,
  type AccessRequestStatus,
  cancelAccessRequestContract,
  type CreateAccessRequestBody,
  createAccessRequestContract,
  discoverAccessRequestsContract,
  type DiscoverAccessRequestsQuery,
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
import { accessGrantKeys, hasKeyPrefix } from '@/hooks/queries/utils/access-grant-keys'
import {
  ACCESS_REQUESTS_STALE_TIME,
  accessRequestKeys,
  type DiscoveryPagesQuery,
} from '@/hooks/queries/utils/access-request-keys'
import { invalidateWorkspaceUsage } from '@/hooks/queries/utils/invalidate-usage'
import { organizationKeys } from '@/hooks/queries/utils/organization-keys'
import { permissionGroupKeys } from '@/hooks/queries/utils/permission-group-keys'
import { workspaceBudgetKeys } from '@/hooks/queries/utils/workspace-budget-keys'
import { workspaceUsageKeys } from '@/hooks/queries/utils/workspace-usage-keys'

const ACCESS_REQUESTS_POLL_INTERVAL = 30_000

/** A workspace's budget reports its pending budget request, so every change to one refreshes it. */
function invalidateBudgetOfRequest(queryClient: QueryClient, request: AccessRequestRecord) {
  if (request.target.kind === 'workspace_usage_limit')
    void queryClient.invalidateQueries({ queryKey: workspaceBudgetKeys.details() })
}
export const ACCESS_REQUEST_PAGE_SIZE = ACCESS_REQUEST_LIST_PAGE_SIZE

/**
 * The offset of the page after `pages`: every row loaded so far. None once the last page says it
 * was the end, or past the furthest offset the API accepts.
 */
function nextOffset<Page extends { hasMore: boolean }>(
  pages: Page[],
  rowCount: (page: Page) => number
): number | undefined {
  if (!pages[pages.length - 1]?.hasMore) return undefined
  const offset = pages.reduce((sum, page) => sum + rowCount(page), 0)
  return offset <= ACCESS_REQUEST_MAX_OFFSET ? offset : undefined
}

/**
 * After a discovery read, refreshes the gates a workspace's discovery reflects: its permission
 * config, and its usage and credit gates when an admin-raised limit is in play.
 */
function refreshDiscoveryGates(queryClient: QueryClient, query: DiscoverAccessRequestsQuery) {
  if (query.kind === 'workspace') {
    void queryClient.refetchQueries(
      {
        queryKey: permissionGroupKeys.userConfig(query.workspaceId),
        exact: true,
        type: 'active',
        stale: true,
      },
      { cancelRefetch: false }
    )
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
}

export function useDiscoverAccessRequests(query: DiscoverAccessRequestsQuery, enabled = true) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: accessRequestKeys.discovery(query),
    queryFn: async ({ signal }) => {
      const result = await requestJson(discoverAccessRequestsContract, { query, signal })
      refreshDiscoveryGates(queryClient, query)
      return result
    },
    enabled:
      Boolean(query.kind === 'workspace' ? query.workspaceId : query.organizationId) && enabled,
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: (query) =>
      query.state.data?.organizationId === null ? false : ACCESS_REQUESTS_POLL_INTERVAL,
  })
}

/**
 * Polls a paged list only while its first page alone is loaded. TanStack refetches every loaded
 * page in turn, so a list paged further would re-read all of them each tick; mutations still
 * invalidate it.
 */
function pollWhileOnePage(pages: readonly unknown[] | undefined) {
  return (pages?.length ?? 1) > 1 ? false : ACCESS_REQUESTS_POLL_INTERVAL
}

/** The requestable catalog a page at a time, for the settings Browse list. */
export function useDiscoverAccessRequestPages(query: DiscoveryPagesQuery) {
  const queryClient = useQueryClient()
  return useInfiniteQuery({
    queryKey: accessRequestKeys.discoveryPages(query),
    queryFn: async ({ pageParam, signal }) => {
      const result = await requestJson(discoverAccessRequestsContract, {
        query: { ...query, offset: pageParam },
        signal,
      })
      refreshDiscoveryGates(queryClient, query)
      return result
    },
    initialPageParam: 0,
    getNextPageParam: (_lastPage, pages) => nextOffset(pages, (page) => page.entries.length),
    enabled: Boolean(query.kind === 'workspace' ? query.workspaceId : query.organizationId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.organizationId === null
        ? false
        : pollWhileOnePage(query.state.data?.pages),
  })
}

/** One of the viewer's requests, by id. */
export function useMyAccessRequests(scope: AccessRequestScope, requestId: string) {
  return useQuery({
    queryKey: accessRequestKeys.mine(scope, requestId),
    queryFn: ({ signal }) =>
      requestJson(listMyAccessRequestsContract, {
        query: { ...scope, offset: 0, limit: ACCESS_REQUEST_PAGE_SIZE, requestId },
        signal,
      }),
    enabled: Boolean(scope.kind === 'workspace' ? scope.workspaceId : scope.organizationId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: ACCESS_REQUESTS_POLL_INTERVAL,
  })
}

/** The viewer's requests a page at a time, for the settings list. */
export function useMyAccessRequestPages(scope: AccessRequestScope, enabled = true) {
  return useInfiniteQuery({
    queryKey: accessRequestKeys.minePages(scope),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listMyAccessRequestsContract, {
        query: { ...scope, offset: pageParam, limit: ACCESS_REQUEST_PAGE_SIZE },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (_lastPage, pages) => nextOffset(pages, (page) => page.requests.length),
    enabled:
      Boolean(scope.kind === 'workspace' ? scope.workspaceId : scope.organizationId) && enabled,
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: (query) => pollWhileOnePage(query.state.data?.pages),
  })
}

/** An organization's requests a page at a time, for the review list. */
export function useOrganizationAccessRequestPages(
  organizationId: string,
  status: AccessRequestStatus | 'all',
  search: string
) {
  return useInfiniteQuery({
    queryKey: accessRequestKeys.organizationPages(organizationId, status, search),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listOrganizationAccessRequestsContract, {
        params: { id: organizationId },
        query: {
          offset: pageParam,
          limit: ACCESS_REQUEST_PAGE_SIZE,
          ...(status === 'all' ? {} : { status }),
          ...(search ? { search } : {}),
        },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (_lastPage, pages) => nextOffset(pages, (page) => page.requests.length),
    enabled: Boolean(organizationId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    refetchInterval: (query) => pollWhileOnePage(query.state.data?.pages),
  })
}

/**
 * What approving a request would do. `outcome` only shapes a permission request's preview, as
 * `grant` (the people who asked, where `appliesIn` says), `workspace_grant` (the workspace) or
 * `policy` (their whole group); other requests ignore it. Switching outcome keeps the previous
 * preview on screen until the new one answers.
 */
export function useAccessRequestPreview(
  organizationId: string,
  requestId: string,
  outcome: AccessRequestApplyOutcome,
  appliesIn?: AccessRequestGrantPlace
) {
  return useQuery({
    queryKey: accessRequestKeys.previewFor(organizationId, requestId, outcome, appliesIn),
    queryFn: ({ signal }) =>
      requestJson(previewAccessRequestContract, {
        params: { id: organizationId, requestId },
        query: { outcome, ...(appliesIn ? { appliesIn } : {}) },
        signal,
      }),
    enabled: Boolean(organizationId && requestId),
    staleTime: ACCESS_REQUESTS_STALE_TIME,
    placeholderData: (previous, previousQuery) =>
      hasKeyPrefix(previousQuery?.queryKey, accessRequestKeys.preview(organizationId, requestId))
        ? previous
        : undefined,
  })
}

export function useCreateAccessRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateAccessRequestBody) =>
      requestJson(createAccessRequestContract, { body }),
    onSuccess: ({ request }) => {
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: accessRequestKeys.details() })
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
        void queryClient.invalidateQueries({ queryKey: accessGrantKeys.all })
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
