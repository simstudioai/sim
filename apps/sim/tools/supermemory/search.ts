import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  SUPERMEMORY_SEARCH_RESULT_PROPERTIES,
  type SupermemorySearchParams,
  type SupermemorySearchResponse,
} from '@/tools/supermemory/types'
import {
  mapSupermemorySearchResult,
  supermemoryHeaders,
  supermemoryNamespaceParams,
  supermemoryNamespaceUrl,
  supermemoryOAuth,
} from '@/tools/supermemory/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Searches a namespace's memories and source passages. Search is a documented read, sent as a POST.
 * @see https://supermemory.ai/docs/recall/search
 */
export const supermemorySearchTool: ToolConfig<SupermemorySearchParams, SupermemorySearchResponse> =
  {
    id: 'supermemory_search',
    name: 'Supermemory Search Memories',
    description:
      'Search a Supermemory namespace with a question or phrase and get back the most relevant memories, source passages, or both.',
    version: '1.0.0',
    effect: 'read',
    oauth: supermemoryOAuth,
    errorExtractor: ErrorExtractorId.SUPERMEMORY_ERRORS,
    params: {
      ...supermemoryNamespaceParams,
      query: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Question, topic, or phrase to find relevant context for, such as "What does this customer prefer for delivery?"',
      },
      searchMode: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'What to search: hybrid (default) returns memories and source passages, memories returns learned facts only, chunks returns source passages only',
      },
      limit: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Maximum number of results, from 1 to 100 (defaults to 10)',
      },
      threshold: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Minimum relevance score from 0 to 1 (defaults to 0.3). Raise it for fewer, closer matches; lower it for more results.',
      },
    },
    request: {
      modelInput: {
        mode: 'project',
        select: (params) => ({ query: params.query }),
      },
      url: (params) => supermemoryNamespaceUrl(params.namespace, 'search'),
      method: 'POST',
      headers: (params) => supermemoryHeaders(params.accessToken),
      body: (params) => ({
        query: params.query,
        ...(params.searchMode ? { searchMode: params.searchMode } : {}),
        ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
        ...(typeof params.threshold === 'number' ? { threshold: params.threshold } : {}),
      }),
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          results: toArray(data.results).map(mapSupermemorySearchResult),
          searchTime: toNumberOrNull(data.searchTime) ?? 0,
        },
      }
    },
    outputs: {
      results: {
        type: 'array',
        description: 'Matching memories and source passages, most relevant first',
        items: { type: 'object', properties: SUPERMEMORY_SEARCH_RESULT_PROPERTIES },
      },
      searchTime: { type: 'number', description: 'Server-side search time in milliseconds' },
    },
  }
