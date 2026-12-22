import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { LOOKUP_FIELD_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoLookupEnrichFieldsParams,
  ZoomInfoLookupEnrichFieldsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoLookupEnrichFieldsTool: InternalToolConfig<
  ZoomInfoLookupEnrichFieldsParams,
  ZoomInfoLookupEnrichFieldsResponse
> = {
  id: 'zoominfo_lookup_enrich_fields',
  name: 'ZoomInfo Lookup Enrich Fields',
  description: 'List the input or output fields of a ZoomInfo enrich endpoint.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    enrichEntity: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Enrich endpoint: company, contact, scoop, news, intent, technology, hashtag, orgChart, or corporate-hierarchy',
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
