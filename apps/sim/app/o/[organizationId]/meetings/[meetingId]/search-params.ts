import { parseAsInteger, parseAsStringLiteral } from 'nuqs/server'

/** Both are absent until the reader opens or closes a panel; `line` opens it at that line. */
export const meetingParsers = {
  panel: parseAsStringLiteral(['transcript', 'ask', 'closed'] as const),
  line: parseAsInteger,
} as const
