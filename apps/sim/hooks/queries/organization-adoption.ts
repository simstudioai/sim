import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  ADOPTION_MAX_PAGE,
  type AdoptionBreakdownDimension,
  type AdoptionMemberSort,
  getOrganizationAdoptionBreakdownContract,
  getOrganizationAdoptionSummaryContract,
  listOrganizationAdoptionMembersContract,
} from '@/lib/api/contracts/organization-adoption'
import {
  organizationUsageKeys,
  type OrganizationUsageWindowKey,
} from '@/hooks/queries/utils/organization-usage-keys'

const ORGANIZATION_ADOPTION_STALE_TIME = 60 * 1000

const organizationAdoptionKeys = {
  all: (organizationId: string) =>
    [...organizationUsageKeys.all(organizationId), 'adoption'] as const,
  summary: (organizationId: string, window: OrganizationUsageWindowKey) =>
    [...organizationAdoptionKeys.all(organizationId), 'summary', window] as const,
  members: (organizationId: string, window: OrganizationUsageWindowKey, sort: AdoptionMemberSort) =>
    [...organizationAdoptionKeys.all(organizationId), 'members', window, sort] as const,
  breakdown: (
    organizationId: string,
    window: OrganizationUsageWindowKey,
    dimension: AdoptionBreakdownDimension
  ) => [...organizationAdoptionKeys.all(organizationId), 'breakdown', window, dimension] as const,
}

/** Active members by window and surface, and the daily active series, for one Insights period. */
export function useOrganizationAdoptionSummary(
  organizationId: string,
  window: OrganizationUsageWindowKey
) {
  return useQuery({
    queryKey: organizationAdoptionKeys.summary(organizationId, window),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationAdoptionSummaryContract, {
        params: { id: organizationId },
        query: window,
        signal,
      }),
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_ADOPTION_STALE_TIME,
  })
}

/** Members with their use of each surface in the period, one page at a time. */
export function useOrganizationAdoptionMembers(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  sort: AdoptionMemberSort
) {
  return useInfiniteQuery({
    queryKey: organizationAdoptionKeys.members(organizationId, window, sort),
    queryFn: ({ pageParam, signal }) =>
      requestJson(listOrganizationAdoptionMembersContract, {
        params: { id: organizationId },
        query: { ...window, sort, page: pageParam },
        signal,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) =>
      lastPage.hasMore && pages.length <= ADOPTION_MAX_PAGE ? pages.length : undefined,
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_ADOPTION_STALE_TIME,
  })
}

/** Adoption grouped by department, Search MCP tool, or Search MCP client. */
export function useOrganizationAdoptionBreakdown(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  dimension: AdoptionBreakdownDimension
) {
  return useQuery({
    queryKey: organizationAdoptionKeys.breakdown(organizationId, window, dimension),
    queryFn: ({ signal }) =>
      requestJson(getOrganizationAdoptionBreakdownContract, {
        params: { id: organizationId },
        query: { ...window, dimension },
        signal,
      }),
    enabled: Boolean(organizationId),
    staleTime: ORGANIZATION_ADOPTION_STALE_TIME,
  })
}
