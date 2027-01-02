import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { NativeDocument, NativeSearchInput } from '@/lib/knowledge/live/types'

/** Sources whose documents are events, dated by when they started. */
const EVENT_SOURCES: ReadonlySet<string> = new Set([
  'google_calendar',
  'google_meet',
  'zoom',
  'fireflies',
  'granola',
  'sim_meetings',
])

/** The generic date range uses the source's useful timeline; update filters stay independent. */
export function sourceDate(document: NativeDocument, provider: string): string | undefined {
  const value = EVENT_SOURCES.has(provider) ? document.eventStartAt : document.modifiedAt
  return value && Number.isFinite(Date.parse(value)) ? value : undefined
}

export function sourceDateType(
  provider: string,
  document: NativeDocument
): 'event_start' | 'message' | 'modified' {
  return EVENT_SOURCES.has(provider)
    ? 'event_start'
    : provider === 'gmail' || (provider === 'slack' && document.kind !== 'file')
      ? 'message'
      : 'modified'
}

export function hasDateBounds(filters?: WorkspaceSearchFilters): boolean {
  return Boolean(
    filters?.startDate || filters?.endDate || filters?.modifiedAfter || filters?.modifiedBefore
  )
}

/** The provider-date order results must follow, or undefined when ranked by relevance. */
export function dateSortDirection(filters?: WorkspaceSearchFilters): 'asc' | 'desc' | undefined {
  if (!filters?.sortBy || filters.sortBy === 'relevance') return undefined
  return filters.sortBy === 'oldest' ? 'asc' : 'desc'
}

/** Whether the documents' source dates run in `direction`, ties allowed and undated ones skipped. */
export function inSourceDateOrder(
  documents: readonly NativeDocument[],
  provider: string,
  direction: 'asc' | 'desc'
): boolean {
  let previous: number | undefined
  for (const document of documents) {
    const date = Date.parse(sourceDate(document, provider) ?? '')
    if (!Number.isFinite(date)) continue
    if (previous !== undefined && (direction === 'asc' ? date < previous : date > previous))
      return false
    previous = date
  }
  return true
}

/**
 * A newest- or oldest-first listing without terms or dates lists items up to now, the default
 * Slack's conversations.history applies to an omitted `latest`. Providers need a bound to list
 * without search terms, so the implied one is made explicit and checked like any other.
 */
export function withImpliedListingBound(
  filters: WorkspaceSearchFilters | undefined,
  now: Date
): WorkspaceSearchFilters | undefined {
  if (!dateSortDirection(filters) || hasDateBounds(filters)) return filters
  return { ...filters, endDate: now.toISOString() }
}

/** Calendar and provider dates are checked separately from the record's modification date. */
export function matchesSourceDates(
  document: NativeDocument,
  provider: string,
  filters?: WorkspaceSearchFilters
): boolean {
  if (!filters?.startDate && !filters?.endDate) return true
  const date = Date.parse(sourceDate(document, provider) ?? '')
  return Number.isFinite(date) && withinSourceDates(date, filters)
}

/** Whether `time` is inside the requested start dates, each bound widened by `marginMs`. */
export function withinSourceDates(
  time: number,
  filters: WorkspaceSearchFilters | undefined,
  marginMs = 0
): boolean {
  return (
    (!filters?.startDate || time >= Date.parse(filters.startDate) - marginMs) &&
    (!filters?.endDate || time < Date.parse(filters.endDate) + marginMs)
  )
}

/** Date-only native filters can safely omit the text clause instead of searching a literal wildcard. */
export function nativeText(input: NativeSearchInput): string {
  return (input.native?.query ?? input.query).trim()
}
