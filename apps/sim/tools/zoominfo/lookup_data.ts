import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { LOOKUP_VALUE_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type { ZoomInfoLookupDataParams, ZoomInfoLookupDataResponse } from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoLookupDataTool: InternalToolConfig<
  ZoomInfoLookupDataParams,
  ZoomInfoLookupDataResponse
> = {
  id: 'zoominfo_lookup_data',
  name: 'ZoomInfo Lookup Data',
  description:
    'List the values ZoomInfo accepts for a search filter, such as industries or intent topics.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    lookupField: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Lookup list to read: board-members, buying-groups, company-rankings, company-types, continents, countries, departments, employee-count, funding-round-types, hashtags, industries, intent-topics, job-functions, job-titles, management-levels, metro-regions, naics-codes, news-categories, revenue-ranges, scoop-departments, scoop-topics, scoop-types, sic-codes, states, sub-unit-types, tech-categories, tech-products, tech-skills, tech-vendors, years-of-experience',
    },
    lookupCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Category filter (hashtags only)',
    },
    lookupParentCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Parent category filter (hashtags and tech lookups)',
    },
    lookupSubCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subcategory filter (hashtags and tech lookups)',
    },
    lookupVendor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Vendor filter (hashtags and tech lookups)',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { values: extractDataArray(data) } }
  },

  outputs: {
    values: LOOKUP_VALUE_OUTPUT,
  },
}
