import { hashKey, useInfiniteQuery } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { type AuditLogPage, listAuditLogsContract } from '@/lib/api/contracts/audit-logs'
import { getEndDateFromTimeRange, getStartDateFromTimeRange } from '@/lib/logs/filters'
import type { TimeRange } from '@/stores/logs/filters/types'

const AUDIT_LOG_LIST_STALE_TIME = 30 * 1000

/**
 * The settings feed and its export show everyone who acted on the organization, not only its current
 * members: former members, external workspace members, and Sim staff.
 */
export const AUDIT_LOG_INCLUDE_DEPARTED = 'true'

const auditLogKeys = {
  all: ['audit-logs'] as const,
  lists: () => [...auditLogKeys.all, 'list'] as const,
  /**
   * What a key is allowed to see: the organization, and the workspace within it.
   *
   * It leads the key, ahead of the filters, because previous data may be held across
   * a filter change but never across a scope change — and a leading scope makes that
   * a prefix comparison rather than a reach inside the filter object.
   */
  scope: (organizationId: string, workspaceId?: string) =>
    [...auditLogKeys.lists(), organizationId, workspaceId ?? ''] as const,
  list: (organizationId: string, filters: AuditLogFilters) =>
    [...auditLogKeys.scope(organizationId, filters.workspaceId), filters] as const,
}

/** The scope a key reads from, which is everything but its trailing filter object. */
function auditListScopeIdentity(key: readonly unknown[]): string {
  return hashKey(key.slice(0, -1))
}

export interface AuditLogFilters {
  search?: string
  action?: string
  resourceType?: string
  actorId?: string
  /** Narrows the feed to one workspace in the organization. */
  workspaceId?: string
  /**
   * The window as chosen, never as resolved: a preset like 'Past 30 days' resolves
   * against the clock, so a resolved timestamp in the key would change on every render
   * and refetch in a loop. {@link resolveAuditLogWindow} resolves it at request time.
   */
  timeRange: TimeRange
  /** The picked bounds of a 'Custom range'; ignored for presets. */
  startDate?: string
  endDate?: string
}

/** The ISO bounds the window covers now, for the feed request and the CSV export alike. */
export function resolveAuditLogWindow(filters: AuditLogFilters) {
  return {
    startDate: getStartDateFromTimeRange(filters.timeRange, filters.startDate)?.toISOString(),
    endDate: getEndDateFromTimeRange(filters.timeRange, filters.endDate)?.toISOString(),
  }
}

type AuditLogWindow = ReturnType<typeof resolveAuditLogWindow>

/**
 * Where the next page starts. The window rides along with the cursor because a preset
 * rolls with the clock: resolving it again per page would pair a cursor with a window it
 * was not cut from, so one walk resolves it once, on its first page.
 */
interface AuditLogPageParam {
  cursor: string
  window: AuditLogWindow
}

async function fetchAuditLogs(
  organizationId: string,
  filters: AuditLogFilters,
  pageParam: AuditLogPageParam | undefined,
  signal?: AbortSignal
): Promise<AuditLogPage & { window: AuditLogWindow }> {
  const bounds = pageParam?.window ?? resolveAuditLogWindow(filters)
  const page = await requestJson(listAuditLogsContract, {
    query: {
      organizationId,
      includeDeparted: AUDIT_LOG_INCLUDE_DEPARTED,
      limit: '50',
      search: filters.search,
      action: filters.action,
      resourceType: filters.resourceType,
      actorId: filters.actorId,
      workspaceId: filters.workspaceId,
      ...bounds,
      cursor: pageParam?.cursor,
    },
    signal,
  })
  return { ...page, window: bounds }
}

export function useAuditLogs(organizationId: string, filters: AuditLogFilters, enabled = true) {
  const queryKey = auditLogKeys.list(organizationId, filters)
  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchAuditLogs(organizationId, filters, pageParam, signal),
    initialPageParam: undefined as AuditLogPageParam | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.nextCursor ? { cursor: lastPage.nextCursor, window: lastPage.window } : undefined,
    enabled: Boolean(organizationId) && enabled,
    staleTime: AUDIT_LOG_LIST_STALE_TIME,
    /**
     * Held across a filter change, never across a scope change.
     *
     * Search, types and the window are all part of the key, so without a placeholder
     * the feed blanks to its empty state on each keystroke and the Export action's
     * `isPlaceholderData` guard is dead. But the organization and the workspace are in
     * the key too, and holding across either shows rows the current scope does not
     * cover — one tenant's entries under another's heading, or the organization's
     * under a workspace-scoped URL — with Export armed against them.
     */
    placeholderData: (previous, previousQuery) =>
      previous &&
      previousQuery &&
      auditListScopeIdentity(previousQuery.queryKey) === auditListScopeIdentity(queryKey)
        ? previous
        : undefined,
  })
}
