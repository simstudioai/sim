import { toArray } from '@sim/utils/object'
import type { TaplioListPostsParams, TaplioListPostsResponse } from '@/tools/taplio/types'
import { TAPLIO_POST_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioPost,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioListPostsTool: ToolConfig<TaplioListPostsParams, TaplioListPostsResponse> = {
  id: 'taplio_list_posts',
  name: 'Taplio List Posts',
  description: 'List scheduled and published LinkedIn posts, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by status: scheduled, sending, or sent',
    },
    from: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only posts from this date (ISO 8601)',
    },
    to: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only posts up to this date (ISO 8601)',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/posts', {
        status: params.status,
        from: params.from,
        to: params.to,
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
      output: { posts: toArray(data).map(mapTaplioPost), nextCursor },
    }
  },
  outputs: {
    posts: {
      type: 'array',
      description: 'Posts, newest first',
      items: { type: 'object', properties: TAPLIO_POST_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
