import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { COMPANY_SEARCH_OUTPUT } from '@/tools/zoominfo/outputs'
import {
  zoominfoAdditionalFiltersParam,
  zoominfoAuthParams,
  zoominfoFirmographicParams,
  zoominfoPageParams,
} from '@/tools/zoominfo/params'
import type {
  ZoomInfoSearchCompaniesParams,
  ZoomInfoSearchCompaniesResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoSearchCompaniesTool: InternalToolConfig<
  ZoomInfoSearchCompaniesParams,
  ZoomInfoSearchCompaniesResponse
> = {
  id: 'zoominfo_search_companies',
  name: 'ZoomInfo Search Companies',
  description: 'Search the ZoomInfo company database by name, industry, location, and size.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company name',
    },
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID (comma-separated for multiple)',
    },
    companyWebsite: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Company website in http://www.example.com format (comma-separated for multiple)',
    },
    companyTicker: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Stock ticker symbols — JSON array, comma-separated list, or single ticker. Sent to the API as an array.',
    },
    ...zoominfoFirmographicParams,
    excludeDefunctCompanies: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exclude inactive companies',
    },
    ...zoominfoAdditionalFiltersParam,
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by: name, employeeCount, or revenue',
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
      output: { companies: extractDataArray(data), ...extractPagination(data) },
    }
  },

  outputs: {
    companies: COMPANY_SEARCH_OUTPUT,
    ...paginationOutputProperties,
  },
}
