import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesDealIdParams, FreshsalesDeletedResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteDealTool: ToolConfig<
  FreshsalesDealIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_deal',
  name: 'Freshsales Delete Deal',
  description: 'Delete a deal.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    dealId: recordIdParam('ID of the deal to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/deals/${freshsalesId(params.dealId, 'dealId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.dealId, 'dealId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the deal' },
    id: { type: 'string', description: 'ID of the deleted deal' },
  },
}
