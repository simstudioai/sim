import { toRecord } from '@sim/utils/object'
import { FRESHSALES_SALES_ACTIVITY_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_SALES_ACTIVITY_PARAMS,
  freshsalesSalesActivityBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type {
  FreshsalesSalesActivityResponse,
  FreshsalesUpdateSalesActivityParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateSalesActivityTool: ToolConfig<
  FreshsalesUpdateSalesActivityParams,
  FreshsalesSalesActivityResponse
> = {
  id: 'freshsales_update_sales_activity',
  name: 'Freshsales Update Sales Activity',
  description: 'Update a sales activity. Only the fields given change.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    salesActivityId: recordIdParam('ID of the sales activity to update'),
    ...FRESHSALES_SALES_ACTIVITY_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_activities/${freshsalesId(params.salesActivityId, 'salesActivityId')}`
      ),
    method: 'PUT',
    body: (params) => ({ sales_activity: requireChanges(freshsalesSalesActivityBody(params)) }),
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
      description: 'The updated sales activity',
      properties: FRESHSALES_SALES_ACTIVITY_PROPERTIES,
    },
  },
}
