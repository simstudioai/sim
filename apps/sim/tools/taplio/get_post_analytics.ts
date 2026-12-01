import { toArray } from '@sim/utils/object'
import type { TaplioPostAnalyticsParams, TaplioPostAnalyticsResponse } from '@/tools/taplio/types'
import { TAPLIO_ANALYTICS_POST_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioAnalyticsPost,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioGetPostAnalyticsTool: ToolConfig<
  TaplioPostAnalyticsParams,
  TaplioPostAnalyticsResponse
> = {
  id: 'taplio_get_post_analytics',
  name: 'Taplio Get Post Analytics',
  description: 'Get impressions, likes, comments, and reposts for each published LinkedIn post.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    from: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Start date (YYYY-MM-DD)',
    },
    to: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'End date (YYYY-MM-DD)',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/analytics/posts', {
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
      output: { postAnalytics: toArray(data).map(mapTaplioAnalyticsPost), nextCursor },
    }
  },
  outputs: {
    postAnalytics: {
      type: 'array',
      description: 'Published posts with their metrics',
      items: { type: 'object', properties: TAPLIO_ANALYTICS_POST_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
