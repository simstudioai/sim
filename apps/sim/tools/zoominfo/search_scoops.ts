import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { SCOOP_OUTPUT } from '@/tools/zoominfo/outputs'
import {
  zoominfoAdditionalFiltersParam,
  zoominfoAuthParams,
  zoominfoFirmographicParams,
  zoominfoPageParams,
  zoominfoScoopParams,
} from '@/tools/zoominfo/params'
import type {
  ZoomInfoSearchScoopsParams,
  ZoomInfoSearchScoopsResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoSearchScoopsTool: InternalToolConfig<
  ZoomInfoSearchScoopsParams,
  ZoomInfoSearchScoopsResponse
> = {
  id: 'zoominfo_search_scoops',
  name: 'ZoomInfo Search Scoops',
  description:
    'Search scoops (company events such as projects, hires, and partnerships) across all companies.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    ...zoominfoScoopParams,
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID (comma-separated for multiple)',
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
      description:
        'Company website in http://www.example.com format (comma-separated for multiple)',
    },
    ...zoominfoFirmographicParams,
    ...zoominfoAdditionalFiltersParam,
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field to sort by: scoopId, originalPublishedDate, description, link, or linkText',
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
    return { success: true, output: { scoops: extractDataArray(data), ...extractPagination(data) } }
  },

  outputs: {
    scoops: SCOOP_OUTPUT,
    ...paginationOutputProperties,
  },
}
