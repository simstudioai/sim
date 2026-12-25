import { truncateAtCodePoint } from '@sim/utils/string'
import { createParser, createSerializer, parseAsStringLiteral } from 'nuqs/server'
import { MEETING_SEARCH_MAX_LENGTH } from '@/lib/meetings/constants'

const boundedSearch = (value: string) => truncateAtCodePoint(value, MEETING_SEARCH_MAX_LENGTH, '')

/** Whose meetings the list shows, and the search that narrows them by title or summary. */
export const meetingsParsers = {
  view: parseAsStringLiteral(['mine', 'shared', 'deleted'] as const).withDefault('mine'),
  search: createParser({ parse: boundedSearch, serialize: boundedSearch }).withDefault(''),
} as const

export const meetingsUrlKeys = { history: 'push', clearOnDefault: true } as const

/** An address carrying the list's view and search, so a meeting's Back returns to that list. */
export const serializeMeetingsView = createSerializer(meetingsParsers)
