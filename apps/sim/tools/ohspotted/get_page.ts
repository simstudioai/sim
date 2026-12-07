import { toRecord } from '@sim/utils/object'
import type { OhSpottedGetPageParams, OhSpottedGetPageResponse } from '@/tools/ohspotted/types'
import { OHSPOTTED_PAGE_OUTPUT_PROPERTIES } from '@/tools/ohspotted/types'
import { mapOhSpottedPage } from '@/tools/ohspotted/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ohspottedGetPageTool: ToolConfig<OhSpottedGetPageParams, OhSpottedGetPageResponse> = {
  id: 'ohspotted_get_page',
  name: 'OhSpotted Get Followed Page',
  description: 'Get a followed company page or job post with its state and latest signal.',
  version: '1.0.0',
  effect: 'read',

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
    method: 'GET',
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
        ...mapOhSpottedPage(data),
      },
    }
  },

  outputs: {
    ...OHSPOTTED_PAGE_OUTPUT_PROPERTIES,
  },
}
