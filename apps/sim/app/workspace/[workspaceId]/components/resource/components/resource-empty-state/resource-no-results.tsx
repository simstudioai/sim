import { Chip } from '@sim/emcn'

interface ResourceNoResultsProps {
  /**
   * The query the rows were actually filtered by — the debounced value, never the instant
   * URL one, or the copy describes a query the list has not run yet. Empty when only filters
   * narrowed the list.
   */
  search: string
  /** Applied filter chips, so the copy can name filters as the thing that matched nothing. */
  filterCount: number
  /** Clears the query and every filter, restoring the open folder's contents. */
  onClear: () => void
  /** The line for a search that matched nothing, naming where it looked. */
  searchMessage?: string
  /** The line for filters that matched nothing, naming what they narrow. */
  filterMessage?: string
}

/**
 * What a list shows when a search or filter matched nothing: one muted line naming the scope,
 * with a clear chip. Distinct from the list's empty line, which would be a lie here — see
 * {@link resourceListState}.
 *
 * The line states a scope the user cannot otherwise see: a search spans every folder, while
 * filters narrow only the open folder. The search branch wins when both are set, because the
 * wider scope is the more surprising of the two.
 */
export function ResourceNoResults({
  search,
  filterCount,
  onClear,
  searchMessage = 'No results in any folder',
  filterMessage = 'No results in this folder',
}: ResourceNoResultsProps) {
  const trimmed = search.trim()
  return (
    <span className='flex flex-wrap items-center gap-2'>
      {trimmed ? searchMessage : filterMessage}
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
