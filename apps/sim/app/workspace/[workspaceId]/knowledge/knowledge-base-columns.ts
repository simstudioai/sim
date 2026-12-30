import type { ResourceColumn } from '@/app/workspace/[workspaceId]/components/resource/resource'

/** The Knowledge list's columns, shared with its loading frame so the two never drift. */
export const KNOWLEDGE_BASE_COLUMNS: readonly ResourceColumn[] = [
  { id: 'name', header: 'Name' },
  { id: 'documents', header: 'Documents', align: 'end', dropOrder: 6 },
  { id: 'tokens', header: 'Tokens', align: 'end', dropOrder: 3 },
  { id: 'connectors', header: 'Connectors', dropOrder: 5 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 7 },
]

export const KNOWLEDGE_BASES_SEARCH_PLACEHOLDER = 'Search knowledge bases…'
