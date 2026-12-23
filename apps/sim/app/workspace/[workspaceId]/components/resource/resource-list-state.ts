interface ResourceListEmptyInput {
  rowCount: number
  /** The list query's first load. No rows yet means "not arrived", not "none exist". */
  isLoading: boolean
  /** The query is serving the previous key's rows while the new key refetches. */
  isPlaceholderData: boolean
  /** A failed load also leaves the list empty. */
  error: unknown
  /**
   * The search term the rows are actually filtered by — the debounced value, never the
   * instant URL one.
   */
  search: string
  filterCount: number
  /**
   * Whether the folder tree has resolved. Folder rows share the list with resource rows,
   * so a workspace holding only folders looks empty until they arrive. Omit for lists
   * without folder navigation.
   */
  foldersResolved?: boolean
}

/**
 * What a resource list should render in place of rows.
 *
 * - `rows` — rows are showing, or none have settled yet, so the table renders itself.
 * - `empty` — the workspace, or the open folder, genuinely holds nothing; the "No … yet" (or
 *   "This folder is empty") line is the true answer.
 * - `no-results` — a search or filter matched nothing. Distinct from `empty`, because the
 *   "No … yet" line would be a lie, and distinct from `rows`,
 *   because rendering neither leaves an unexplained blank table.
 *
 * Rows read as `rows` (not `empty`) while the list is still arriving (server prefetches may
 * seed nothing), while the query serves the previous key's rows, after a failed load, and
 * until the folder tree resolves. `search` must be the debounced value the rows are filtered
 * by, or the line flashes for one debounce window after a search is cleared.
 */
export function resourceListState({
  rowCount,
  isLoading,
  isPlaceholderData,
  error,
  search,
  filterCount,
  foldersResolved = true,
}: ResourceListEmptyInput): 'rows' | 'empty' | 'no-results' {
  const settled = rowCount === 0 && !isLoading && !isPlaceholderData && !error && foldersResolved
  if (!settled) return 'rows'
  const narrowed = Boolean(search.trim()) || filterCount > 0
  return narrowed ? 'no-results' : 'empty'
}
