import { toArray } from '@sim/utils/object'
import type { TaplioListCommentsParams, TaplioListCommentsResponse } from '@/tools/taplio/types'
import { TAPLIO_COMMENT_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioComment,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioListCommentsTool: ToolConfig<
  TaplioListCommentsParams,
  TaplioListCommentsResponse
> = {
  id: 'taplio_list_comments',
  name: 'Taplio List Posted Comments',
  description: 'List the comments the user has posted on LinkedIn through Taplio, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    postUrn: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only comments on this LinkedIn post urn',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/comments', {
        post_urn: params.postUrn,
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
      output: { comments: toArray(data).map(mapTaplioComment), nextCursor },
    }
  },
  outputs: {
    comments: {
      type: 'array',
      description: 'Comments posted by the user, newest first',
      items: { type: 'object', properties: TAPLIO_COMMENT_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
