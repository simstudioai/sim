import { toRecord } from '@sim/utils/object'
import { FRESHSALES_SALES_ACTIVITY_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesSalesActivityIdParams,
  FreshsalesSalesActivityResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesGetSalesActivityTool: ToolConfig<
  FreshsalesSalesActivityIdParams,
  FreshsalesSalesActivityResponse
> = {
  id: 'freshsales_get_sales_activity',
  name: 'Freshsales Get Sales Activity',
  description: 'Get a sales activity by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    salesActivityId: recordIdParam('Sales activity ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_activities/${freshsalesId(params.salesActivityId, 'salesActivityId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        salesActivity: mapFreshworksFields(
          data.sales_activity,
          FRESHSALES_SALES_ACTIVITY_PROPERTIES
        ),
      },
    }
  },
  outputs: {
    salesActivity: {
      type: 'object',
      description: 'The sales activity',
      properties: FRESHSALES_SALES_ACTIVITY_PROPERTIES,
    },
  },
}
