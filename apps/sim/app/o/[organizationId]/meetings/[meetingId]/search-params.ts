import { createSerializer, parseAsInteger, parseAsStringLiteral } from 'nuqs/server'

/** Both are absent until the reader opens or closes a panel; `line` opens it at that line. */
export const meetingParsers = {
  panel: parseAsStringLiteral(['transcript', 'ask', 'closed'] as const),
  line: parseAsInteger,
} as const

/** A meeting page's address with its panel and line, as the page itself reads them. */
export const serializeMeetingView = createSerializer(meetingParsers)
