import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { ORG_CHART_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams, zoominfoPageParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichOrgChartParams,
  ZoomInfoEnrichOrgChartResponse,
} from '@/tools/zoominfo/types'
import {
  extractDataArray,
  extractPagination,
  paginationOutputProperties,
  transformZoomInfoResponse,
} from '@/tools/zoominfo/utils'

export const zoominfoEnrichOrgChartTool: InternalToolConfig<
  ZoomInfoEnrichOrgChartParams,
  ZoomInfoEnrichOrgChartResponse
> = {
  id: 'zoominfo_enrich_org_chart',
  name: 'ZoomInfo Enrich Org Chart',
  description: 'Get a company’s contacts in the given departments, arranged by seniority tier.',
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
    department: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Department — JSON array or comma-separated list. Sent to the API as a comma-separated string. Use Lookup Data for accepted values.',
    },
    contactAccuracyScoreMin: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Minimum accuracy score (70-99)',
    },
    contactAccuracyScoreMax: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum accuracy score (70-99)',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Field to sort by: contactAccuracyScore or lastName',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order (asc or desc)',
    },
    ...zoominfoPageParams,
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return {
      success: true,
      output: { contacts: extractDataArray(data), ...extractPagination(data) },
    }
  },

  outputs: {
    contacts: ORG_CHART_OUTPUT,
    ...paginationOutputProperties,
  },
}
