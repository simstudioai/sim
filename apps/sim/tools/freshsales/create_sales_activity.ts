import { toRecord } from '@sim/utils/object'
import { FRESHSALES_SALES_ACTIVITY_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_SALES_ACTIVITY_PARAMS,
  freshsalesSalesActivityBody,
} from '@/tools/freshsales/params'
import type {
  FreshsalesCreateSalesActivityParams,
  FreshsalesSalesActivityResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateSalesActivityTool: ToolConfig<
  FreshsalesCreateSalesActivityParams,
  FreshsalesSalesActivityResponse
> = {
  id: 'freshsales_create_sales_activity',
  name: 'Freshsales Create Sales Activity',
  description: 'Log a sales activity, such as a meeting or demo, on a contact, account or deal.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_SALES_ACTIVITY_PARAMS, [
      'title',
      'salesActivityTypeId',
      'startDate',
      'endDate',
      'ownerId',
      'targetableType',
      'targetableId',
    ]),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/sales_activities'),
    method: 'POST',
    body: (params) => ({ sales_activity: freshsalesSalesActivityBody(params) }),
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
      description: 'The new sales activity',
      properties: FRESHSALES_SALES_ACTIVITY_PROPERTIES,
    },
  },
}
