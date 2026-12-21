import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { NEWS_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams, zoominfoNewsParams, zoominfoPageParams } from '@/tools/zoominfo/params'
import type { ZoomInfoSearchNewsParams, ZoomInfoSearchNewsResponse } from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoSearchNewsTool: InternalToolConfig<
  ZoomInfoSearchNewsParams,
  ZoomInfoSearchNewsResponse
> = {
  id: 'zoominfo_search_news',
  name: 'ZoomInfo Search News',
  description: 'Search ZoomInfo news articles by category, URL, or date range.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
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
