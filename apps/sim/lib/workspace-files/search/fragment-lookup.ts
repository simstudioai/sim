import {
  FILE_SEARCH_CANDIDATE_LITERAL_CHARS,
  FILE_SEARCH_CHUNK_BYTES,
  FILE_SEARCH_FRAGMENT_OVERLAP_CHARS,
} from '@/lib/workspace-files/search/constants'

/** Shorter than any fragment but a line's last, so an occurrence crosses at most one boundary. */
const FRAGMENT_LITERAL_MAX_CHARS =
  Math.floor(FILE_SEARCH_CHUNK_BYTES / 4) - FILE_SEARCH_FRAGMENT_OVERLAP_CHARS

/** Both parts of a split are longer than the three-code-point seed it replaces. */
const FRAGMENT_SPLIT_MIN_PART_CHARS = FILE_SEARCH_CANDIDATE_LITERAL_CHARS + 1

/** Text the trigram index can look up by: pg_trgm takes trigrams only from letters and digits. */
const TRIGRAM_RUN = /[\p{L}\p{N}]{3}/u

export interface FragmentLookup {
  /** The literal, or the prefix of it that is looked up. */
  literal: string
  /** Every fragment an occurrence touches holds one of these whole. */
  parts: [string] | [string, string]
  /**
   * A crossing occurrence leaves the first part in the last `edge` code points of the earlier
   * fragment or the last part in the first `edge` code points of the later one. `null` for a
   * three-code-point literal, which never crosses.
   */
  edge: number | null
}

/**
 * How long-line fragments are looked up for one literal every match contains.
 *
 * Consecutive fragments of a line repeat two code points, and every fragment but a line's last
 * holds over two thousand, so an occurrence of a shorter literal either lies whole in one fragment
 * or crosses exactly one boundary; a longer literal is looked up by such a prefix. A crossing
 * occurrence leaves its first `p` code points at the end of one fragment and the rest, from
 * `p - 2`, at the start of the next, with `3 <= p < length`. Split at `s`, the first part `[0, s)`
 * then lies whole in the last `length - 1` code points of the first fragment when `p >= s`, and the
 * second part `[s - 2, length)` whole in the first `length - 1` code points of the next fragment
 * when `p < s`. Any single three-code-point window likewise lies whole in one of the two, inside
 * the same edge windows.
 *
 * The split nearest the middle whose parts both hold letters or digits to look up by wins; failing
 * one, a single three-code-point window of letters or digits, then the first three code points.
 * A part finds a fragment through the trigram index. The edge check keeps a fragment only if it
 * holds the literal whole or a part sits where a crossing would put it, so a fragment that merely
 * contains a part elsewhere never reaches line reconstruction. Lines are still verified in full.
 */
export function planFragmentLookup(text: string): FragmentLookup {
  const characters = [...text].slice(0, FRAGMENT_LITERAL_MAX_CHARS)
  const literal = characters.join('')
  const length = characters.length
  if (length <= FILE_SEARCH_CANDIDATE_LITERAL_CHARS)
    return { literal, parts: [literal], edge: null }
  const edge = length - 1
  const middle = Math.round((length + FILE_SEARCH_FRAGMENT_OVERLAP_CHARS) / 2)
  const lowest = FRAGMENT_SPLIT_MIN_PART_CHARS
  const highest = length + FILE_SEARCH_FRAGMENT_OVERLAP_CHARS - FRAGMENT_SPLIT_MIN_PART_CHARS
  for (let offset = 0; middle - offset >= lowest || middle + offset <= highest; offset++) {
    for (const split of new Set([middle - offset, middle + offset])) {
      if (split < lowest || split > highest) continue
      const head = characters.slice(0, split).join('')
      const tail = characters.slice(split - FILE_SEARCH_FRAGMENT_OVERLAP_CHARS).join('')
      if (TRIGRAM_RUN.test(head) && TRIGRAM_RUN.test(tail))
        return { literal, parts: [head, tail], edge }
    }
  }
  for (let start = 0; start + FILE_SEARCH_CANDIDATE_LITERAL_CHARS <= length; start++) {
    const window = characters.slice(start, start + FILE_SEARCH_CANDIDATE_LITERAL_CHARS).join('')
    if (TRIGRAM_RUN.test(window)) return { literal, parts: [window], edge }
  }
  return {
    literal,
    parts: [characters.slice(0, FILE_SEARCH_CANDIDATE_LITERAL_CHARS).join('')],
    edge,
  }
}
