import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

export const DOCUMENT_COLUMNS: readonly ResourceColumn[] = [
  { id: 'name', header: 'Name', widthMultiplier: 0.8 },
  { id: 'size', header: 'Size', widthMultiplier: 0.75, align: 'end', dropOrder: 4 },
  { id: 'tokens', header: 'Tokens', widthMultiplier: 0.75, align: 'end', dropOrder: 2 },
  { id: 'chunks', header: 'Chunks', widthMultiplier: 0.75, align: 'end', dropOrder: 3 },
  { id: 'uploaded', header: 'Uploaded', dropOrder: 1 },
  { id: 'status', header: 'Status' },
  { id: 'tags', header: 'Tags', dropOrder: 5 },
]

export const DOCUMENTS_SEARCH_PLACEHOLDER = 'Search documents…'
