import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { TECHNOLOGY_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichTechnologiesParams,
  ZoomInfoEnrichTechnologiesResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoEnrichTechnologiesTool: InternalToolConfig<
  ZoomInfoEnrichTechnologiesParams,
  ZoomInfoEnrichTechnologiesResponse
> = {
  id: 'zoominfo_enrich_technologies',
  name: 'ZoomInfo Enrich Technologies',
  description: 'List the technologies a company uses.',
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
        technologies: extractDataArray(data),
        totalResults: extractPagination(data).totalResults,
      },
    }
  },

  outputs: {
    technologies: TECHNOLOGY_OUTPUT,
    totalResults: paginationOutputProperties.totalResults,
  },
}
