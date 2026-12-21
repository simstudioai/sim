import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { RECOMMENDED_CONTACT_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoRecommendContactsParams,
  ZoomInfoRecommendContactsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoRecommendContactsTool: InternalToolConfig<
  ZoomInfoRecommendContactsParams,
  ZoomInfoRecommendContactsResponse
> = {
  id: 'zoominfo_recommend_contacts',
  name: 'ZoomInfo Recommend Contacts',
  description: 'Get recommended contacts at a company for a sales motion.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ZoomInfo ID of the company to find contacts in',
    },
    useCaseType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Sales motion: PROSPECTING, DEAL_ACCELERATION, or RENEWAL_AND_GROWTH',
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
    return { success: true, output: { contacts: extractDataArray(data) } }
  },

  outputs: {
    contacts: RECOMMENDED_CONTACT_OUTPUT,
  },
}
