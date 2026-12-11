import { parseAsStringLiteral } from 'nuqs/server'

/** Whose meetings the list shows. */
export const meetingsParsers = {
  view: parseAsStringLiteral(['mine', 'shared', 'deleted'] as const).withDefault('mine'),
} as const

export const meetingsUrlKeys = { history: 'push', clearOnDefault: true } as const
