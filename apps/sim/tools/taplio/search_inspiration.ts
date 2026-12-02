import { toArray } from '@sim/utils/object'
import type {
  TaplioSearchInspirationParams,
  TaplioSearchInspirationResponse,
} from '@/tools/taplio/types'
import { TAPLIO_INSPIRATION_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioInspiration,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioSearchInspirationTool: ToolConfig<
  TaplioSearchInspirationParams,
  TaplioSearchInspirationResponse
> = {
  id: 'taplio_search_inspiration',
  name: 'Taplio Search Inspiration',
  description:
    'Search high-performing LinkedIn posts in the Taplio inspiration library. Each search counts toward the daily allowance of the Taplio plan.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Keywords to search for',
    },
    language: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Language code, such as en or fr',
    },
    author: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Author name to filter by',
    },
    minLikes: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Minimum number of likes (up to 1000)',
    },
    minComments: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Minimum number of comments (up to 1000)',
    },
    maxDaysOld: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum post age in days (up to 365)',
    },
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/inspirations', {
        query: params.query,
        lang: params.language,
        author: params.author,
        min_likes: params.minLikes,
        min_comments: params.minComments,
        max_days_old: params.maxDaysOld,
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
      output: { inspirations: toArray(data).map(mapTaplioInspiration), nextCursor },
    }
  },
  outputs: {
    inspirations: {
      type: 'array',
      description: 'Matching high-performing LinkedIn posts',
      items: { type: 'object', properties: TAPLIO_INSPIRATION_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
