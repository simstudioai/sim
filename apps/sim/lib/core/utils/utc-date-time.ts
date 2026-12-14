/**
 * The instant an ISO 8601 date or date-time names, reading a value without an offset as UTC rather
 * than the server's local time. Null for anything else.
 */
export function parseUtcDateTime(value: string): Date | null {
  const trimmed = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}(T|$)/.test(trimmed)) return null
  const hasNoOffset = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)
  const date = new Date(hasNoOffset ? `${trimmed}Z` : trimmed)
  return Number.isNaN(date.getTime()) ? null : date
}
