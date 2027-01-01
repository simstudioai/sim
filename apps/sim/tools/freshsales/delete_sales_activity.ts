import { recordIdParam } from '@/tools/freshsales/params'
import type {
  FreshsalesDeletedResponse,
  FreshsalesSalesActivityIdParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteSalesActivityTool: ToolConfig<
  FreshsalesSalesActivityIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_sales_activity',
  name: 'Freshsales Delete Sales Activity',
  description: 'Delete a sales activity.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    salesActivityId: recordIdParam('ID of the sales activity to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(
        params.domain,
        `/sales_activities/${freshsalesId(params.salesActivityId, 'salesActivityId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.salesActivityId, 'salesActivityId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the sales activity' },
    id: { type: 'string', description: 'ID of the deleted sales activity' },
  },
}
