import { useCallback, useState } from 'react'
import type { SortDirection } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/types'
import type { ConsoleEntry } from '@/stores/terminal'

/**
 * The terminal log list's sort order, newest first by default.
 *
 * @returns The sort direction, its toggle, and a sorter for console entries
 */
export function useTerminalSort() {
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc')

  const toggleSort = useCallback(() => {
    setSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'))
  }, [])

  /** Sorts by `executionOrder`, the monotonically increasing integer the server assigns. */
  const sortEntries = useCallback(
    (entries: ConsoleEntry[]): ConsoleEntry[] =>
      [...entries].sort((a, b) => {
        const comparison = a.executionOrder - b.executionOrder
        return sortDirection === 'asc' ? comparison : -comparison
      }),
    [sortDirection]
  )

  return { sortDirection, toggleSort, sortEntries }
}
