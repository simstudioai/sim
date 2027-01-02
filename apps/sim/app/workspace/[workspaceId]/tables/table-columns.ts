import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** The Tables list's columns, shared with its loading frame so the two never drift. */
export const TABLE_COLUMNS: readonly ResourceColumn[] = [
  { id: 'name', header: 'Name' },
  { id: 'columns', header: 'Columns', align: 'end', dropOrder: 3 },
  { id: 'rows', header: 'Rows', align: 'end', dropOrder: 5 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

export const TABLES_SEARCH_PLACEHOLDER = 'Search tables…'
