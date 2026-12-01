import { toArray, toRecord } from '@sim/utils/object'
import type {
  TaplioCuratedFeed,
  TaplioListCuratedFeedsParams,
  TaplioListCuratedFeedsResponse,
} from '@/tools/taplio/types'
import { TAPLIO_CURATED_FEED_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

function mapCuratedFeed(payload: unknown): TaplioCuratedFeed {
  const data = toRecord(payload)
  return {
    id: typeof data.id === 'string' ? data.id : null,
    name: typeof data.name === 'string' ? data.name : null,
  }
}

export const taplioListCuratedFeedsTool: ToolConfig<
  TaplioListCuratedFeedsParams,
  TaplioListCuratedFeedsResponse
> = {
  id: 'taplio_list_curated_feeds',
  name: 'Taplio List Curated Feeds',
  description:
    'List the curated LinkedIn feeds that Find Posts to Comment On can read from, such as LinkedIn Growth.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
  },
  request: {
    url: () => buildTaplioUrl('/engagement/feeds'),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { feeds: toArray(data).map(mapCuratedFeed) } }
  },
  outputs: {
    feeds: {
      type: 'array',
      description: 'Curated feeds',
      items: { type: 'object', properties: TAPLIO_CURATED_FEED_PROPERTIES },
    },
  },
}
