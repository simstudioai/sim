import type {
  UsageBreakdownDimension,
  UsageWindowPreset,
} from '@/lib/api/contracts/organization-usage'
import type { SearchRequestGrouping } from '@/lib/billing/search-requests/types'

/**
 * Query keys for organization usage.
 *
 * Not a `'use client'` module: a key factory imported by a server-evaluated
 * prefetch would become a client reference and throw when called.
 *
 * The keys nest under `['organizations', 'detail', orgId]` deliberately, so the
 * existing `invalidateQueries({ queryKey: organizationKeys.detail(orgId) })` calls —
 * after a member's credit limit changes, for instance — sweep usage too.
 */

export interface OrganizationUsageWindowKey {
  preset: UsageWindowPreset
  startDate?: string
  endDate?: string
  timezone: string
}

export const organizationUsageKeys = {
  all: (organizationId: string) => ['organizations', 'detail', organizationId, 'usage'] as const,
  overviews: (organizationId: string) =>
    [...organizationUsageKeys.all(organizationId), 'overview'] as const,
  /**
   * `window` last: it is the one segment the overview's `placeholderData` may cross, so
   * the scope's identity — organization and workspace — is a plain prefix that a
   * retained overview can never cross.
   */
  overview: (organizationId: string, window: OrganizationUsageWindowKey, workspaceId?: string) =>
    [...organizationUsageKeys.overviews(organizationId), workspaceId ?? '', window] as const,
  calendars: (organizationId: string) =>
    [...organizationUsageKeys.all(organizationId), 'calendar'] as const,
  calendar: (organizationId: string, timezone: string, workspaceId?: string) =>
    [...organizationUsageKeys.calendars(organizationId), workspaceId ?? '', timezone] as const,
  breakdowns: (organizationId: string, window: OrganizationUsageWindowKey) =>
    [...organizationUsageKeys.all(organizationId), 'breakdown', window] as const,
  breakdown: (
    organizationId: string,
    window: OrganizationUsageWindowKey,
    dimension: UsageBreakdownDimension,
    limit: number,
    workspaceId?: string
  ) =>
    [
      ...organizationUsageKeys.breakdowns(organizationId, window),
      dimension,
      workspaceId ?? '',
      /*
        Last deliberately: it is the one segment the breakdown's `placeholderData`
        ignores, so the list's identity is a plain prefix rather than an index-based
        filter that would silently drop `workspaceId` if a segment were ever appended.
        It also lets an invalidation target one dimension and workspace across every
        row limit.
      */
      limit,
    ] as const,
  searchRequests: (
    organizationId: string,
    window: OrganizationUsageWindowKey,
    groupBy: SearchRequestGrouping
  ) => [...organizationUsageKeys.all(organizationId), 'search-requests', groupBy, window] as const,
  events: (organizationId: string, window: OrganizationUsageWindowKey, sources: string[]) =>
    [...organizationUsageKeys.all(organizationId), 'events', window, sources] as const,
}
