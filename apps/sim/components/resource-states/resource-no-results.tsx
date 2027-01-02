import { Chip } from '@sim/emcn'

interface ResourceNoResultsProps {
  /**
   * The query the rows were actually filtered by — the debounced value, never the instant
   * URL one, or the copy describes a query the list has not run yet. Empty when only filters
   * narrowed the list.
   */
  search: string
  /** Applied filters, so the clear chip names what it clears. */
  filterCount: number
  /** Clears the query and every filter, restoring the open folder's contents. */
  onClear: () => void
  /** What the list holds, plural (`tables`, `logs`): the line reads `No matching ${noun}`. */
  noun: string
}

/**
 * What a list shows when a search or filter matched nothing: one muted `No matching …` line with
 * a clear chip. Distinct from the list's empty line, which would be a lie here — see
 * {@link resourceListState}.
 */
export function ResourceNoResults({ search, filterCount, onClear, noun }: ResourceNoResultsProps) {
  const trimmed = search.trim()
  return (
    <span className='flex flex-wrap items-center gap-2'>
      No matching {noun}
      <Chip onClick={onClear}>
        {trimmed && filterCount > 0
          ? 'Clear search and filters'
          : trimmed
            ? 'Clear search'
            : 'Clear filters'}
      </Chip>
    </span>
  )
}
