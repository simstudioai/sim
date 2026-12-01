import { toArray, toRecord } from '@sim/utils/object'
import type {
  TaplioAnalyticsDay,
  TaplioAnalyticsOverviewResponse,
  TaplioDateRangeParams,
} from '@/tools/taplio/types'
import { TAPLIO_ANALYTICS_DAY_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function mapAnalyticsDay(payload: unknown): TaplioAnalyticsDay {
  const data = toRecord(payload)
  const metrics = toRecord(data.metrics)
  return {
    date: typeof data.bucket === 'string' ? data.bucket : null,
    impressions: numberOrNull(metrics.impressions),
    likes: numberOrNull(metrics.likes),
    comments: numberOrNull(metrics.comments),
    shares: numberOrNull(metrics.shares),
    followers: numberOrNull(metrics.followers),
    profileViews: numberOrNull(metrics.profile_views),
    connections: numberOrNull(metrics.connections),
  }
}

export const taplioGetAnalyticsOverviewTool: ToolConfig<
  TaplioDateRangeParams,
  TaplioAnalyticsOverviewResponse
> = {
  id: 'taplio_get_analytics_overview',
  name: 'Taplio Get Analytics Overview',
  description:
    'Get daily LinkedIn account metrics (impressions, engagement, followers, profile views) for a date range.',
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
  },
  request: {
    url: (params) => buildTaplioUrl('/analytics/overview', { from: params.from, to: params.to }),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    const overview = toRecord(data)
    return {
      success: true,
      output: {
        from: typeof overview.from === 'string' ? overview.from : null,
        to: typeof overview.to === 'string' ? overview.to : null,
        days: toArray(overview.series).map(mapAnalyticsDay),
      },
    }
  },
  outputs: {
    from: { type: 'string', description: 'Start of the range', nullable: true },
    to: { type: 'string', description: 'End of the range', nullable: true },
    days: {
      type: 'array',
      description: 'One entry per day with its metrics',
      items: { type: 'object', properties: TAPLIO_ANALYTICS_DAY_PROPERTIES },
    },
  },
}
