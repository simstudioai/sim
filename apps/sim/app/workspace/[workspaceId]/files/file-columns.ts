import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** The Files list's columns, shared with its loading frame so the two never drift. */
export const FILE_COLUMNS: readonly ResourceColumn[] = [
  { id: 'name', header: 'Name', widthMultiplier: 1.15 },
  { id: 'size', header: 'Size', widthMultiplier: 0.85, align: 'end', dropOrder: 5 },
  { id: 'type', header: 'Type', dropOrder: 3 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

export const FILES_SEARCH_PLACEHOLDER = 'Search files…'
