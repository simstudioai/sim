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
export function formatDay(iso: string): string {
  const date = new Date(iso)
  return (date.getFullYear() === new Date().getFullYear() ? dayFormat : dayWithYearFormat).format(
    date
  )
}

function isToday(date: Date): boolean {
  return date.toDateString() === new Date().toDateString()
}

/** `today at 6:00 AM`, or the day and time. */
export function formatMoment(iso: string): string {
  const date = new Date(iso)
  return `${isToday(date) ? 'today' : formatDay(iso)} at ${timeFormat.format(date)}`
}

/** `6:00 AM` for today, or the day and time. */
export function formatMomentShort(iso: string): string {
  const date = new Date(iso)
  return isToday(date) ? timeFormat.format(date) : formatMoment(iso)
}
