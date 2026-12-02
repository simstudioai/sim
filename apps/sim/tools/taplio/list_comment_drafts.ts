import { toArray } from '@sim/utils/object'
import type {
  TaplioListCommentDraftsParams,
  TaplioListCommentDraftsResponse,
} from '@/tools/taplio/types'
import { TAPLIO_COMMENT_DRAFT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioCommentDraft,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioListCommentDraftsTool: ToolConfig<
  TaplioListCommentDraftsParams,
  TaplioListCommentDraftsResponse
> = {
  id: 'taplio_list_comment_drafts',
  name: 'Taplio List Comment Drafts',
  description: 'List Taplio comment drafts, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by status: draft, pending, posted, failed, or cancelled',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/comments/drafts', {
        status: params.status,
        limit: params.limit,
        cursor: params.cursor,
      }),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data, nextCursor } = await readTaplioData(response)
    return {
      success: true,
      output: { commentDrafts: toArray(data).map(mapTaplioCommentDraft), nextCursor },
    }
  },
  outputs: {
    commentDrafts: {
      type: 'array',
      description: 'Comment drafts, newest first',
      items: { type: 'object', properties: TAPLIO_COMMENT_DRAFT_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
