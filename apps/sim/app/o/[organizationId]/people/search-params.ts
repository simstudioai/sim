import { truncateAtCodePoint } from '@sim/utils/string'
import { createParser, createSerializer, parseAsStringLiteral } from 'nuqs/server'
import { PEOPLE_ID_MAX_LENGTH, PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'

export const boundedSearch = (value: string) =>
  truncateAtCodePoint(value, PEOPLE_SEARCH_MAX_LENGTH, '')

/**
 * `panel` is the admin dialog open over the chart (directory sync or import); `focus` is the person
 * picked in the chart, their card open; `search` lights everyone whose name, email, title,
 * department or location matches.
 */
export const peopleParsers = {
  panel: parseAsStringLiteral(['sync', 'import'] as const),
  focus: createParser({
    parse: (value) => (value.length > 0 && value.length <= PEOPLE_ID_MAX_LENGTH ? value : null),
    serialize: (value) => value,
  }).withDefault(''),
  search: createParser({ parse: boundedSearch, serialize: boundedSearch }).withDefault(''),
} as const

export const peopleUrlKeys = { history: 'replace', clearOnDefault: true } as const

/** Links into the People page, such as a profile's Back returning to the person in the chart. */
export const serializePeopleView = createSerializer(peopleParsers)
