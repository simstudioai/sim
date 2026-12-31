import type {
  AirtableListCommentsParams,
  AirtableListCommentsResponse,
} from '@/tools/airtable/types'
import {
  AIRTABLE_COMMENT_PROPERTIES,
  airtablePageSize,
  airtableRecordUrl,
  mapAirtableComment,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Lists a record's comments, newest first, one page at a time.
 *
 * @see https://airtable.com/developers/web/api/list-comments
 */
export const airtableListCommentsTool: ToolConfig<
  AirtableListCommentsParams,
  AirtableListCommentsResponse
> = {
  id: 'airtable_list_comments',
  name: 'Airtable List Comments',
  description: 'List the comments on an Airtable record',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.AIRTABLE_ERRORS,

  oauth: {
    required: true,
    provider: 'airtable',
    requiredScopes: ['data.recordComments:read'],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    baseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Airtable base ID (starts with "app", e.g., "appXXXXXXXXXXXXXX")',
    },
    tableId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Table ID (starts with "tbl") or table name',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record ID whose comments to list (starts with "rec")',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of comments per page (max 100, default 100)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination offset from a previous response, to fetch the next page of comments',
    },
  },

  request: {
    url: (params) => {
      const query = new URLSearchParams()
      const pageSize = airtablePageSize(params.pageSize)
      if (pageSize !== undefined) query.append('pageSize', String(pageSize))
      if (params.offset?.trim()) query.append('offset', params.offset.trim())
      const queryString = query.toString()
      return `${airtableRecordUrl(params)}/comments${queryString ? `?${queryString}` : ''}`
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    const comments = (data.comments ?? []).map(mapAirtableComment)
    return {
      success: true,
      output: {
        comments,
        metadata: {
          offset: data.offset ?? null,
          totalComments: comments.length,
        },
      },
    }
  },

  outputs: {
    comments: {
      type: 'array',
      description: 'Comments on the record, newest first',
      items: { type: 'object', properties: AIRTABLE_COMMENT_PROPERTIES },
    },
    metadata: {
      type: 'json',
      description: 'Pagination offset and the number of comments returned',
      properties: {
        offset: {
          type: 'string',
          description: 'Pagination offset for the next page',
          nullable: true,
        },
        totalComments: { type: 'number', description: 'Number of comments returned' },
      },
    },
  },
}
