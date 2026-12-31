import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { NEWS_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams, zoominfoNewsParams, zoominfoPageParams } from '@/tools/zoominfo/params'
import type { ZoomInfoEnrichNewsParams, ZoomInfoEnrichNewsResponse } from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoEnrichNewsTool: InternalToolConfig<
  ZoomInfoEnrichNewsParams,
  ZoomInfoEnrichNewsResponse
> = {
  id: 'zoominfo_enrich_news',
  name: 'ZoomInfo Enrich News',
  description: 'Get news articles about one company.',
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
    ...zoominfoNewsParams,
    ...zoominfoPageParams,
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return {
      success: true,
      output: { articles: extractDataArray(data), ...extractPagination(data) },
    }
  },

  outputs: {
    articles: NEWS_OUTPUT,
    ...paginationOutputProperties,
  },
}
