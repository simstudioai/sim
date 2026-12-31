import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'

/** Native bounds may be widened for provider precision; returned metadata is checked exactly. */
export function nativeDateBounds(input: { filters?: WorkspaceSearchFilters }): {
  start?: string
  end?: string
} {
  const filters = input.filters
  const start = [filters?.startDate, filters?.modifiedAfter]
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0]
  const end = [filters?.endDate, filters?.modifiedBefore]
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  return {
    ...(start ? { start: new Date(start).toISOString() } : {}),
    ...(end ? { end: new Date(end).toISOString() } : {}),
  }
}
