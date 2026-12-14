/**
 * Terminal filter configuration state
 */
export interface TerminalFilters {
  blockIds: Set<string>
  statuses: Set<'error' | 'info'>
}

/**
 * Sort direction options
 */
export type SortDirection = 'asc' | 'desc'
