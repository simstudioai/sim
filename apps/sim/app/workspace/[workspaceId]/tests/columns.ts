import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** Shared by the page and its loading chrome so the fallback matches the table. */
export const TEST_COLUMNS = [
  { id: 'name', header: 'Name' },
  { id: 'status', header: 'Status' },
  { id: 'cases', header: 'Cases', align: 'end', dropOrder: 3 },
  { id: 'owner', header: 'Created by', dropOrder: 1 },
  { id: 'lastRun', header: 'Last run', dropOrder: 4 },
  { id: 'updated', header: 'Last updated', dropOrder: 2 },
] as const satisfies readonly ResourceColumn[]

export const TESTS_SEARCH_PLACEHOLDER = 'Search tests…'
