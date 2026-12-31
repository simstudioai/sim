import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { SIMILAR_CONTACT_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoFindSimilarContactsParams,
  ZoomInfoFindSimilarContactsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoFindSimilarContactsTool: InternalToolConfig<
  ZoomInfoFindSimilarContactsParams,
  ZoomInfoFindSimilarContactsResponse
> = {
  id: 'zoominfo_find_similar_contacts',
  name: 'ZoomInfo Find Similar Contacts',
  description: 'Find contacts that resemble a reference person.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    referencePersonId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ZoomInfo contact ID of the reference person',
    },
    targetCompanyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ZoomInfo ID of the company to search in',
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
    contacts: SIMILAR_CONTACT_OUTPUT,
  },
}
