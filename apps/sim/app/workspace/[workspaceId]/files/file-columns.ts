import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components'

/** The Files list's columns, shared with its loading frame so the two never drift. */
export const FILE_COLUMNS: ResourceColumn[] = [
  { id: 'name', header: 'Name', widthMultiplier: 1.15 },
  { id: 'size', header: 'Size', widthMultiplier: 0.85, align: 'end', dropOrder: 5 },
  { id: 'type', header: 'Type', widthMultiplier: 1.0, dropOrder: 3 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]
