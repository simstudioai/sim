/**
 * Compact date labels for dense table rows (`Jul 31`, `Jul 31 14:22`).
 *
 * Lives in `lib/` rather than beside the logs table because three unrelated
 * features render it — logs, credit usage, and audit logs — and the previous
 * home (`app/workspace/[workspaceId]/logs/utils.ts`) also exports registry-backed
 * badge components. Importing a date formatter from there pulled
 * `@/blocks/registry` → all 282 block configs → the tool registry into every
 * consumer's bundle.
 */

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

const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const dayWithYearFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const timeFormat = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

/** `Dec 31`, with the year only when it is not this one. */
export function formatDay(iso: string, now = new Date()): string {
  const date = new Date(iso)
  return (date.getFullYear() === now.getFullYear() ? dayFormat : dayWithYearFormat).format(date)
}

/** `today at 6:00 AM`, or the day and time. */
export function formatMoment(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const day = date.toDateString() === now.toDateString() ? 'today' : formatDay(iso, now)
  return `${day} at ${timeFormat.format(date)}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/** `in 16 days`, counted in calendar days. */
export function formatDaysLeft(iso: string, now = new Date()): string {
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((midnight(new Date(iso)) - midnight(now)) / DAY_MS)
  if (days <= 0) return 'today'
  return days === 1 ? 'tomorrow' : `in ${days} days`
}
