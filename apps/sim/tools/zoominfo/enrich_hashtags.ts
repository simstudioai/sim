import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { HASHTAG_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichHashtagsParams,
  ZoomInfoEnrichHashtagsResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoEnrichHashtagsTool: InternalToolConfig<
  ZoomInfoEnrichHashtagsParams,
  ZoomInfoEnrichHashtagsResponse
> = {
  id: 'zoominfo_enrich_hashtags',
  name: 'ZoomInfo Enrich Hashtags',
  description: 'List the ZoomInfo hashtags that classify a company.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    companyId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ZoomInfo company ID',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return {
      success: true,
      output: {
        hashtags: extractDataArray(data),
        totalResults: extractPagination(data).totalResults,
      },
    }
  },

  outputs: {
    hashtags: HASHTAG_OUTPUT,
    totalResults: paginationOutputProperties.totalResults,
  },
}
