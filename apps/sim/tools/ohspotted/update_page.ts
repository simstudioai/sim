import { toRecord } from '@sim/utils/object'
import type {
  OhSpottedUpdatePageParams,
  OhSpottedUpdatePageResponse,
} from '@/tools/ohspotted/types'
import { OHSPOTTED_PAGE_OUTPUT_PROPERTIES } from '@/tools/ohspotted/types'
import { mapOhSpottedPage } from '@/tools/ohspotted/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ohspottedUpdatePageTool: ToolConfig<
  OhSpottedUpdatePageParams,
  OhSpottedUpdatePageResponse
> = {
  id: 'ohspotted_update_page',
  name: 'OhSpotted Update Followed Page',
  description:
    "Pause or resume a followed page's daily read, mute it in the daily email, or mark its signals as seen.",
  version: '1.0.0',
  effect: 'write',

  params: {
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Id of the followed page, returned when it was added',
    },
    paused: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'true stops the daily read (and its cost); false resumes it, which needs the credits of one read',
    },
    muted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true leaves the page out of the daily email; it is still read',
    },
    seen: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'true marks every signal found on the page so far as seen',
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
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      ...(params.paused != null && { paused: params.paused }),
      ...(params.muted != null && { muted: params.muted }),
      ...(params.seen === true && { seen: true }),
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
