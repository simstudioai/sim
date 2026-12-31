import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { INTENT_OUTPUT } from '@/tools/zoominfo/outputs'
import {
  zoominfoAdditionalFiltersParam,
  zoominfoAuthParams,
  zoominfoFirmographicParams,
  zoominfoPageParams,
  zoominfoSignalParams,
} from '@/tools/zoominfo/params'
import type {
  ZoomInfoSearchIntentParams,
  ZoomInfoSearchIntentResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoSearchIntentTool: InternalToolConfig<
  ZoomInfoSearchIntentParams,
  ZoomInfoSearchIntentResponse
> = {
  id: 'zoominfo_search_intent',
  name: 'ZoomInfo Search Intent',
  description: 'Search for companies showing intent signals on specific topics.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    topics: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Up to 50 intent topics as JSON array or comma-separated list (e.g. ["CRM Software","Marketing Automation"]). Use Lookup Data for accepted values.',
    },
    ...zoominfoSignalParams,
    ...zoominfoFirmographicParams,
    ...zoominfoAdditionalFiltersParam,
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: signalDate, companyName, signalScore, category, topic, or audienceStrength',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order (asc or desc)',
    },
    ...zoominfoPageParams,
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return {
      success: true,
      output: { signals: extractDataArray(data), ...extractPagination(data) },
    }
  },

  outputs: {
    signals: INTENT_OUTPUT,
    ...paginationOutputProperties,
  },
}
