import { createSerializer, parseAsInteger, parseAsStringLiteral } from 'nuqs/server'

/** What a meeting's owner reads it by. */
export const MEETING_TABS = [
  { value: 'summary', label: 'Summary' },
  { value: 'notes', label: 'My notes' },
] as const

/**
 * All are absent until the reader chooses: `panel` once they open or close one, `line` to open the
 * transcript at that line, and `tab` because a meeting with only notes opens on them.
 */
export const meetingParsers = {
  tab: parseAsStringLiteral(['summary', 'notes'] as const),
  panel: parseAsStringLiteral(['transcript', 'ask', 'closed'] as const),
  line: parseAsInteger,
} as const

/** A meeting page's address with its panel and line, as the page itself reads them. */
export const serializeMeetingView = createSerializer(meetingParsers)
