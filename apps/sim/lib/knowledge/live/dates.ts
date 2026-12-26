import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { isCustomSearchSource } from '@/lib/api/contracts/mothership-assistant-tools'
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

/** An organization's own source says per record whether it is an event. */
function isEventDated(provider: string, document: NativeDocument): boolean {
  return (
    EVENT_SOURCES.has(provider) ||
    (isCustomSearchSource(provider) && Boolean(document.eventStartAt))
  )
}

/** The generic date range uses the source's useful timeline; update filters stay independent. */
export function sourceDate(document: NativeDocument, provider: string): string | undefined {
  const value = isEventDated(provider, document) ? document.eventStartAt : document.modifiedAt
  return value && Number.isFinite(Date.parse(value)) ? value : undefined
}

export function sourceDateType(
  provider: string,
  document: NativeDocument
): 'event_start' | 'message' | 'modified' {
  return isEventDated(provider, document)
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
  return (
    Number.isFinite(date) &&
    (!filters.startDate || date >= Date.parse(filters.startDate)) &&
    (!filters.endDate || date < Date.parse(filters.endDate))
  )
}

/** Date-only native filters can safely omit the text clause instead of searching a literal wildcard. */
export function nativeText(input: NativeSearchInput): string {
  return (input.native?.query ?? input.query).trim()
}
