import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { SIMILAR_COMPANY_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoFindSimilarCompaniesParams,
  ZoomInfoFindSimilarCompaniesResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoFindSimilarCompaniesTool: InternalToolConfig<
  ZoomInfoFindSimilarCompaniesParams,
  ZoomInfoFindSimilarCompaniesResponse
> = {
  id: 'zoominfo_find_similar_companies',
  name: 'ZoomInfo Find Similar Companies',
  description: 'Find companies that resemble a reference company.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo ID of the reference company. Provide companyId or companyName.',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full name of the reference company, used when companyId is not set',
    },
    sameIndustry: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only companies in the same industry as the reference company',
    },
    sameCountry: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only companies in the same country as the reference company',
    },
    sameRevenueRange: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only companies in the same revenue range as the reference company',
    },
    sameEmployeeRange: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only companies in the same employee count range as the reference company',
    },
    rpp: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page (1-100, default 25)',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { companies: extractDataArray(data) } }
  },

  outputs: {
    companies: SIMILAR_COMPANY_OUTPUT,
  },
}
