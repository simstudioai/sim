import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { INTENT_OUTPUT } from '@/tools/zoominfo/outputs'
import {
  zoominfoAuthParams,
  zoominfoPageParams,
  zoominfoSignalParams,
} from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichIntentParams,
  ZoomInfoEnrichIntentResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoEnrichIntentTool: InternalToolConfig<
  ZoomInfoEnrichIntentParams,
  ZoomInfoEnrichIntentResponse
> = {
  id: 'zoominfo_enrich_intent',
  name: 'ZoomInfo Enrich Intent',
  description: 'Get intent signals for one company on specific topics.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID. Provide companyId, companyName, or companyWebsite.',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name',
    },
    companyWebsite: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company website in http://www.example.com format',
    },
    topics: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Up to 50 intent topics as JSON array or comma-separated list (e.g. ["CRM Software","Marketing Automation"]). Use Lookup Data for accepted values.',
    },
    ...zoominfoSignalParams,
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: audienceStrength, category, companyName, issueDate, signalDate, signalScore, signalStrength, surgeScore, or topic',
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
