/**
 * Compact date labels for dense table rows (`Jul 31`, `Jul 31 14:22`).
 *
 * Lives in `lib/` rather than beside the logs table because three unrelated
 * features render it — logs, credit usage, and audit logs — and the previous
 * home (`app/workspace/[workspaceId]/logs/utils.tsx`) also exports registry-backed
 * badge components. Importing a date formatter from there pulled
 * `@/blocks/registry` → all 282 block configs → the tool registry into every
 * consumer's bundle.
 */

import { formatDay } from '@sim/utils/formatting'

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/**
 * Formats an ISO-ish date string as `MMM D`, appending `HH:mm` when the input
 * carries a time component. Parsed by string split rather than `Date` so the
 * label reflects the timestamp exactly as stored, with no timezone shifting.
 */
export function formatDateShort(dateStr: string): string {
  const hasTime = dateStr.includes('T')
  const [datePart, timePart] = dateStr.split('T')
  const [, month, day] = datePart.split('-').map(Number)
  const dateLabel = `${MONTHS[month - 1]} ${day}`
  if (hasTime && timePart) {
    return `${dateLabel} ${timePart.slice(0, 5)}`
  }
  return dateLabel
}

const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

/** `6:00 PM`. */
function formatTime(iso: string): string {
  return timeFormat.format(new Date(iso))
}

/** `Dec 31 6:00 PM`: {@link formatDay} and the time, for rows that need the minute (runs). */
export function formatDayTime(iso: string): string {
  return `${formatDay(iso)} ${formatTime(iso)}`
}

/** `Dec 8 10:00 AM – 10:30 AM`, or both days when the span crosses midnight. */
export function formatDayTimeRange(startIso: string, endIso: string): string {
  const sameDay = new Date(startIso).toDateString() === new Date(endIso).toDateString()
  return `${formatDayTime(startIso)} – ${sameDay ? formatTime(endIso) : formatDayTime(endIso)}`
}

/** `today at 6:00 AM`, or the day and time. */
export function formatMoment(iso: string): string {
  const date = new Date(iso)
  const day = date.toDateString() === new Date().toDateString() ? 'today' : formatDay(iso)
  return `${day} at ${formatTime(iso)}`
}
