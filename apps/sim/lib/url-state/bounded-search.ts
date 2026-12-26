import { truncateAtCodePoint } from '@sim/utils/string'
import { createParser } from 'nuqs/server'

/**
 * A list's `search` param, cut to `maxLength` code points on read and write so an oversized
 * address never reaches the query. Defaults to an empty search.
 */
export function parseAsBoundedSearch(maxLength: number) {
  const bound = (value: string) => truncateAtCodePoint(value, maxLength, '')
  return createParser({ parse: bound, serialize: bound }).withDefault('')
}
