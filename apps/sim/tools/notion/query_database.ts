import { toError } from '@sim/utils/errors'
import {
  DATA_SOURCE_ID_PARAM,
  databaseLookupResponse,
  isDataSourceCall,
  type NotionDatabaseLookupResponse,
  notionDatabaseUrl,
  notionDataSourceHeaders,
  notionDataSourceUrl,
  runOnDataSource,
} from '@/tools/notion/data-source'
import type { NotionQueryDatabaseParams, NotionResponse } from '@/tools/notion/types'
import { DATABASE_QUERY_RESULTS_OUTPUT, PAGINATION_OUTPUT_PROPERTIES } from '@/tools/notion/types'
import { clampNotionPageSize, extractTitle, formatPropertyValue } from '@/tools/notion/utils'
import type { ToolConfig } from '@/tools/types'

export const notionQueryDatabaseTool: ToolConfig<
  NotionQueryDatabaseParams,
  NotionResponse | NotionDatabaseLookupResponse
> = {
  id: 'notion_query_database',
  name: 'Query Notion Database',
  description: 'Query and filter Notion database entries with advanced filtering',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'notion',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Notion OAuth access token',
    },
    databaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The UUID of the Notion database to query',
    },
    dataSourceId: DATA_SOURCE_ID_PARAM,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter conditions as JSON (optional)',
    },
    sorts: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort criteria as JSON array (optional)',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 100, max: 100)',
    },
    startCursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor returned by a previous request',
    },
  },

  request: {
    url: (params: NotionQueryDatabaseParams) =>
      isDataSourceCall(params)
        ? notionDataSourceUrl(params.resolvedDataSourceId, '/query')
        : notionDatabaseUrl(params.databaseId),
    method: (params: NotionQueryDatabaseParams) => (isDataSourceCall(params) ? 'POST' : 'GET'),
    headers: notionDataSourceHeaders,
    body: (params: NotionQueryDatabaseParams) => {
      if (!isDataSourceCall(params)) return undefined
      const body: Record<string, unknown> = {}

      if (params.filter) {
        try {
          body.filter = JSON.parse(params.filter)
        } catch (error) {
          throw new Error(`Invalid filter JSON: ${toError(error).message}`)
        }
      }

      if (params.sorts) {
        try {
          body.sorts = JSON.parse(params.sorts)
        } catch (error) {
          throw new Error(`Invalid sorts JSON: ${toError(error).message}`)
        }
      }

      const pageSize = clampNotionPageSize(params.pageSize)
      if (pageSize != null) {
        body.page_size = pageSize
      }

      if (params.startCursor) {
        body.start_cursor = params.startCursor.trim()
      }

      return body
    },
  },

  transformResponse: async (response: Response, params) => {
    const data = await response.json()
    if (!isDataSourceCall(params)) return databaseLookupResponse(data)
    const results = data.results || []

    // Format the results into readable content
    const content = results
      .map((page: any, index: number) => {
        const properties = page.properties || {}
        const title = extractTitle(properties)
        const propertyValues = Object.entries(properties)
          .map(([key, value]: [string, any]) => {
            const formattedValue = formatPropertyValue(value)
            return `  ${key}: ${formattedValue}`
          })
          .join('\n')

        return `Entry ${index + 1}${title ? ` - ${title}` : ''}:\n${propertyValues}`
      })
      .join('\n\n')

    return {
      success: true,
      output: {
        content: content || 'No results found',
        metadata: {
          totalResults: results.length,
          hasMore: data.has_more || false,
          nextCursor: data.next_cursor || null,
          results: results,
        },
      },
    }
  },

  postProcess: runOnDataSource('notion_query_database'),

  outputs: {
    content: {
      type: 'string',
      description: 'Formatted list of database entries with their properties',
    },
    metadata: {
      type: 'object',
      description:
        'Query metadata including total results count, pagination info, and raw results array',
      properties: {
        totalResults: { type: 'number', description: 'Number of results returned' },
        hasMore: PAGINATION_OUTPUT_PROPERTIES.has_more,
        nextCursor: PAGINATION_OUTPUT_PROPERTIES.next_cursor,
        results: DATABASE_QUERY_RESULTS_OUTPUT,
      },
    },
  },
}

// V2 Tool with API-aligned outputs
interface NotionQueryDatabaseV2Response {
  success: boolean
  output: {
    results: any[]
    has_more: boolean
    next_cursor: string | null
    total_results: number
  }
}

export const notionQueryDatabaseV2Tool: ToolConfig<
  NotionQueryDatabaseParams,
  NotionQueryDatabaseV2Response | NotionDatabaseLookupResponse
> = {
  id: 'notion_query_database_v2',
  name: 'Query Notion Database',
  description: 'Query and filter Notion database entries with advanced filtering',
  version: '2.0.0',
  effect: 'read',
  oauth: notionQueryDatabaseTool.oauth,
  params: notionQueryDatabaseTool.params,
  request: notionQueryDatabaseTool.request,

  transformResponse: async (response: Response, params) => {
    const data = await response.json()
    if (!isDataSourceCall(params)) return databaseLookupResponse(data)
    const results = data.results || []

    return {
      success: true,
      output: {
        results,
        has_more: data.has_more || false,
        next_cursor: data.next_cursor || null,
        total_results: results.length,
      },
    }
  },

  postProcess: runOnDataSource('notion_query_database_v2'),

  outputs: {
    results: DATABASE_QUERY_RESULTS_OUTPUT,
    has_more: PAGINATION_OUTPUT_PROPERTIES.has_more,
    next_cursor: PAGINATION_OUTPUT_PROPERTIES.next_cursor,
    total_results: { type: 'number', description: 'Number of results returned' },
  },
}
