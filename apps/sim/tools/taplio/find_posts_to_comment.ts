import { toArray } from '@sim/utils/object'
import type {
  TaplioFindPostsToCommentParams,
  TaplioFindPostsToCommentResponse,
} from '@/tools/taplio/types'
import { TAPLIO_ENGAGEMENT_POST_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioEngagementPost,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioFindPostsToCommentTool: ToolConfig<
  TaplioFindPostsToCommentParams,
  TaplioFindPostsToCommentResponse
> = {
  id: 'taplio_find_posts_to_comment',
  name: 'Taplio Find Posts to Comment On',
  description:
    "Find LinkedIn posts worth engaging with: the user's own recent posts, a curated feed, or the For You selection.",
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    source: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'my_posts (default), curated_feed, or for_you',
    },
    feed: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Curated feed name, with source curated_feed (see List Curated Feeds)',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/engagement/feed', {
        source: params.source,
        feed: params.feed,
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
      output: { engagementPosts: toArray(data).map(mapTaplioEngagementPost), nextCursor },
    }
  },
  outputs: {
    engagementPosts: {
      type: 'array',
      description: 'Posts worth commenting on',
      items: { type: 'object', properties: TAPLIO_ENGAGEMENT_POST_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
