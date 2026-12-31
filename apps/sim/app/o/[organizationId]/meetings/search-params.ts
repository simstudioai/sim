import { createSerializer, parseAsStringLiteral } from 'nuqs/server'
import { MEETING_SEARCH_MAX_LENGTH } from '@/lib/meetings/constants'
import { parseAsBoundedSearch } from '@/lib/url-state'

const MEETING_LIST_VIEWS = ['mine', 'shared'] as const

/** Whose meetings the list shows; deleted ones are in Settings › Recently deleted. */
export type MeetingListView = (typeof MEETING_LIST_VIEWS)[number]

/** Whose meetings the list shows, and the search that narrows them by title or summary. */
export const meetingsParsers = {
  view: parseAsStringLiteral(MEETING_LIST_VIEWS).withDefault('mine'),
  search: parseAsBoundedSearch(MEETING_SEARCH_MAX_LENGTH),
} as const

export const meetingsUrlKeys = { history: 'push', clearOnDefault: true } as const

/** An address carrying the list's view and search, so a meeting's Back returns to that list. */
export const serializeMeetingsView = createSerializer(meetingsParsers)
