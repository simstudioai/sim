import { toArray } from '@sim/utils/object'
import type {
  TaplioFindCommentsToReplyParams,
  TaplioFindCommentsToReplyResponse,
} from '@/tools/taplio/types'
import { TAPLIO_ENGAGEMENT_COMMENT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioEngagementComment,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioFindCommentsToReplyTool: ToolConfig<
  TaplioFindCommentsToReplyParams,
  TaplioFindCommentsToReplyResponse
> = {
  id: 'taplio_find_comments_to_reply',
  name: 'Taplio Find Comments to Reply To',
  description:
    "Find comments on LinkedIn posts that still deserve a reply. The user's own comments and the ones already answered are left out.",
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: '1 to 10 LinkedIn post URLs or urns, separated by commas',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/engagement/comments', {
        post_ids: params.postIds,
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
      output: { engagementComments: toArray(data).map(mapTaplioEngagementComment), nextCursor },
    }
  },
  outputs: {
    engagementComments: {
      type: 'array',
      description: 'Comments worth a reply',
      items: { type: 'object', properties: TAPLIO_ENGAGEMENT_COMMENT_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
