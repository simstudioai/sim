import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import type {
  OhSpottedUnfollowPageParams,
  OhSpottedUnfollowPageResponse,
} from '@/tools/ohspotted/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ohspottedUnfollowPageTool: ToolConfig<
  OhSpottedUnfollowPageParams,
  OhSpottedUnfollowPageResponse
> = {
  id: 'ohspotted_unfollow_page',
  name: 'OhSpotted Stop Following',
  description: 'Take a page off your OhSpotted list. Its signals are no longer shown.',
  version: '1.0.0',
  effect: 'write',

  params: {
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the followed page, returned when it was added',
    },
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'OhSpotted API key',
    },
  },

  request: {
    url: (params) =>
      `https://www.ohspotted.com/api/v1/targets/${safeUrlPathSegment(params.pageId, 'pageId')}`,
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        deleted: toBooleanOrNull(data.deleted),
        pageId: toStringOrNull(data.id),
      },
    }
  },

  outputs: {
    deleted: {
      type: 'boolean',
      description: 'Whether the page was removed',
      optional: true,
    },
    pageId: {
      type: 'string',
      description: 'Id of the removed page',
      optional: true,
    },
  },
}
