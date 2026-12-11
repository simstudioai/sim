import { parseAsInteger, parseAsStringLiteral } from 'nuqs/server'

/** Both are absent until the reader opens the transcript; `line` opens it at that line. */
export const meetingParsers = {
  panel: parseAsStringLiteral(['transcript'] as const),
  line: parseAsInteger,
} as const
