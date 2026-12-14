import type { ToolOutputProperty, ToolResponse } from '@/tools/types'

interface SupermemoryNamespaceParams {
  accessToken?: string
  namespace: string
}

/** Processing modes `POST /ns/{namespace}/document` accepts in `dreaming`. */
type SupermemoryDreamingMode = 'dynamic' | 'instant'

/** Search surfaces `POST /ns/{namespace}/search` accepts in `searchMode`. */
type SupermemorySearchMode = 'hybrid' | 'memories' | 'chunks'

export interface SupermemoryAddParams extends SupermemoryNamespaceParams {
  content: string
  documentId?: string
  metadata?: Record<string, unknown> | string
  dreaming?: SupermemoryDreamingMode
}

export interface SupermemorySearchParams extends SupermemoryNamespaceParams {
  query: string
  searchMode?: SupermemorySearchMode
  limit?: number
  threshold?: number
}

export type SupermemoryProfileParams = SupermemoryNamespaceParams

export interface SupermemorySearchResult {
  id: string
  memory: string | null
  chunk: string | null
  similarity: number
  metadata: Record<string, unknown>
  isLatest: boolean
  isInference: boolean
  system: { createdAt: string | null; updatedAt: string }
}

export interface SupermemoryProfileMemory {
  id: string
  memory: string
}

export interface SupermemoryAddResponse extends ToolResponse {
  output: { id: string; status: string }
}

export interface SupermemorySearchResponse extends ToolResponse {
  output: { results: SupermemorySearchResult[]; searchTime: number }
}

export interface SupermemoryProfileResponse extends ToolResponse {
  output: {
    static: SupermemoryProfileMemory[]
    dynamic: SupermemoryProfileMemory[]
    buckets: Record<string, SupermemoryProfileMemory[]>
  }
}

/** One entry of a profile section, as `POST /ns/{namespace}/profile` documents it. */
export const SUPERMEMORY_PROFILE_MEMORY_PROPERTIES = {
  id: {
    type: 'string',
    description:
      'Memory ID, or an ID starting with aggregated_ for a summary built from several memories',
  },
  memory: { type: 'string', description: 'Memory text' },
} as const satisfies Record<string, ToolOutputProperty>

/** One search result, as `POST /ns/{namespace}/search` documents it. */
export const SUPERMEMORY_SEARCH_RESULT_PROPERTIES = {
  id: { type: 'string', description: 'Stable ID of the matching memory or chunk' },
  memory: {
    type: 'string',
    description: 'Learned fact or context, for memory results',
    nullable: true,
  },
  chunk: {
    type: 'string',
    description: 'Source passage, for chunk results from hybrid or chunk search',
    nullable: true,
  },
  similarity: { type: 'number', description: 'Relevance score used for ranking, from 0 to 1' },
  metadata: { type: 'json', description: 'Metadata attached to the result' },
  isLatest: {
    type: 'boolean',
    description: 'Whether the memory is its latest version (false for forgotten memories)',
  },
  isInference: {
    type: 'boolean',
    description: 'Whether the memory was inferred rather than stated directly (false for chunks)',
  },
  system: {
    type: 'object',
    description: 'Lifecycle timestamps of the result',
    properties: {
      createdAt: {
        type: 'string',
        description: 'ISO 8601 time the result was first created',
        nullable: true,
      },
      updatedAt: { type: 'string', description: 'ISO 8601 time of the latest update' },
    },
  },
} as const satisfies Record<string, ToolOutputProperty>
