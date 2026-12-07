/** One link Sim Search found, as the command palette lists it. */
export interface CommandSearchRow {
  id: string
  title: string
  url: string
  /** The app the link is in, which Home's Recents marks it with once it is opened. */
  connectorType?: string
}

/**
 * Sim Search from the command palette: a submitted query, the links it found and what each offers.
 * Typing never searches; Enter submits.
 */
export interface CommandSearch {
  /** The query the rows answer; empty before the first search. */
  query: string
  status: 'idle' | 'searching' | 'error' | 'ready'
  rows: readonly CommandSearchRow[]
  /** Why the search found nothing when the query is not the reason: no source could be searched. */
  emptyLabel?: string
  submit: (query: string) => void
  open: (row: CommandSearchRow) => void
  /** Asks Assistant to summarize one link in a new chat; absent without chat. */
  summarize?: (row: CommandSearchRow) => void
}
