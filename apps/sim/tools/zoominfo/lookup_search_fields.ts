import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { LOOKUP_FIELD_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoLookupSearchFieldsParams,
  ZoomInfoLookupSearchFieldsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoLookupSearchFieldsTool: InternalToolConfig<
  ZoomInfoLookupSearchFieldsParams,
  ZoomInfoLookupSearchFieldsResponse
> = {
  id: 'zoominfo_lookup_search_fields',
  name: 'ZoomInfo Lookup Search Fields',
  description: 'List the input or output fields of a ZoomInfo search endpoint.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    searchEntity: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search endpoint: company, contact, scoop, news, or intent',
    },
    fieldType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Which fields to list: input or output',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { fields: extractDataArray(data) } }
  },

  outputs: {
    fields: LOOKUP_FIELD_OUTPUT,
  },
}
