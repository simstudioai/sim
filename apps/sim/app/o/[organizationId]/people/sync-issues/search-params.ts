import { truncateAtCodePoint } from '@sim/utils/string'
import { createParser, parseAsStringLiteral } from 'nuqs/server'
import { PEOPLE_SYNC_ISSUE_CATEGORIES } from '@/lib/api/contracts/people-sync'
import { PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'

const boundedSearch = (value: string) => truncateAtCodePoint(value, PEOPLE_SEARCH_MAX_LENGTH, '')

/** `search` matches an account's name, source username or email within the category. */
export const syncIssuesParsers = {
  category: parseAsStringLiteral(PEOPLE_SYNC_ISSUE_CATEGORIES).withDefault('review'),
  search: createParser({ parse: boundedSearch, serialize: boundedSearch }).withDefault(''),
} as const

export const syncIssuesUrlKeys = { history: 'replace', clearOnDefault: true } as const
