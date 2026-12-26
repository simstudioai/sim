import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** A document's chunk columns, shared with its loading frame so the two never drift. */
export const CHUNK_COLUMNS: readonly ResourceColumn[] = [
  { id: 'content', header: 'Content' },
  { id: 'index', header: 'Index', widthMultiplier: 0.6, align: 'end', dropOrder: 1 },
  { id: 'tokens', header: 'Tokens', widthMultiplier: 0.6, align: 'end', dropOrder: 2 },
  { id: 'status', header: 'Status', widthMultiplier: 0.75 },
]

export const CHUNKS_SEARCH_PLACEHOLDER = 'Search chunks…'
