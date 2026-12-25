import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  getOrganizationActivityBreakdownContract,
  getOrganizationActivitySummaryContract,
} from '@/lib/api/contracts/organization-activity'
import {
  ACTIVITY_MAX_PAGE,
  type ActivityDimension,
  type ActivitySort,
} from '@/lib/billing/core/organization-activity'
import {
  organizationUsageKeys,
  type OrganizationUsageWindowKey,
} from '@/hooks/queries/utils/organization-usage-keys'

const ORGANIZATION_ACTIVITY_STALE_TIME = 60 * 1000

const organizationActivityKeys = {
  all: (organizationId: string) =>
    [...organizationUsageKeys.all(organizationId), 'activity'] as const,
  summaries: (organizationId: string) =>
    [...organizationActivityKeys.all(organizationId), 'summary'] as const,
  summary: (organizationId: string, window: OrganizationUsageWindowKey, workspaceId?: string) =>
    [...organizationActivityKeys.summaries(organizationId), window, workspaceId ?? ''] as const,
  breakdowns: (organizationId: string) =>
    [...organizationActivityKeys.all(organizationId), 'breakdown'] as const,
  breakdown: (
    organizationId: string,
    window: OrganizationUsageWindowKey,
    dimension: ActivityDimension,
    sort: ActivitySort,
    workspaceId?: string
  ) =>
    [
      ...organizationActivityKeys.breakdowns(organizationId),
      window,
      workspaceId ?? '',
      dimension,
      sort,
    ] as const,
}

interface ActivityQueryOptions {
  enabled?: boolean
  workspaceId?: string
}

export function useOrganizationActivitySummary(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  { enabled = true, workspaceId }: ActivityQueryOptions = {}
) {
  return useQuery({
    queryKey: organizationActivityKeys.summary(organizationId, window, workspaceId),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationActivitySummaryContract, {
        params: { id: organizationId },
        query: { ...window, workspaceId },
        signal,
      }),
    enabled: Boolean(organizationId) && enabled,
    staleTime: ORGANIZATION_ACTIVITY_STALE_TIME,
  })
}

/** The activity breakdown, one page at a time, up to the server's last page. */
export function useOrganizationActivityBreakdown(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  dimension: ActivityDimension,
  sort: ActivitySort,
  { enabled = true, workspaceId }: ActivityQueryOptions = {}
) {
  return useInfiniteQuery({
    queryKey: organizationActivityKeys.breakdown(
      organizationId,
      window,
      dimension,
      sort,
      workspaceId
    ),
    queryFn: ({ pageParam, signal }) =>
      requestJson(getOrganizationActivityBreakdownContract, {
        params: { id: organizationId },
        query: { ...window, workspaceId, dimension, sort, page: pageParam },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) =>
      lastPage.hasMore && pages.length <= ACTIVITY_MAX_PAGE ? pages.length : undefined,
    enabled: Boolean(organizationId) && enabled,
    staleTime: ORGANIZATION_ACTIVITY_STALE_TIME,
  })
}
