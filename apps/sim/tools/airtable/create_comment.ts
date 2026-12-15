import type {
  AirtableCreateCommentParams,
  AirtableCreateCommentResponse,
} from '@/tools/airtable/types'
import {
  AIRTABLE_COMMENT_PROPERTIES,
  airtableRecordUrl,
  mapAirtableComment,
} from '@/tools/airtable/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Adds a comment to a record, or a threaded reply when `parentCommentId` is set.
 *
 * @see https://airtable.com/developers/web/api/create-comment
 */
export const airtableCreateCommentTool: ToolConfig<
  AirtableCreateCommentParams,
  AirtableCreateCommentResponse
> = {
  id: 'airtable_create_comment',
  name: 'Airtable Create Comment',
  description: 'Add a comment, or a reply to a comment, on an Airtable record',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.AIRTABLE_ERRORS,

  oauth: {
    required: true,
    provider: 'airtable',
    requiredScopes: ['data.recordComments:write'],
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
      description: 'Record ID to comment on (starts with "rec")',
    },
    text: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text. Mention a user with @[usrXXXXXXXXXXXXXX]',
    },
    parentCommentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the comment to reply to (starts with "com"), to post a threaded reply',
    },
  },

  request: {
    url: (params) => `${airtableRecordUrl(params)}/comments`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      text: params.text,
      ...(params.parentCommentId?.trim() ? { parentCommentId: params.parentCommentId.trim() } : {}),
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: { comment: mapAirtableComment(data) },
    }
  },

  outputs: {
    comment: {
      type: 'object',
      description: 'The created comment',
      properties: AIRTABLE_COMMENT_PROPERTIES,
    },
  },
}
