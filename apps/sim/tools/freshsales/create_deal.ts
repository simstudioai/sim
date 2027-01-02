import { toRecord } from '@sim/utils/object'
import { FRESHSALES_DEAL_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_DEAL_PARAMS, freshsalesDealBody } from '@/tools/freshsales/params'
import type { FreshsalesCreateDealParams, FreshsalesDealResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateDealTool: ToolConfig<
  FreshsalesCreateDealParams,
  FreshsalesDealResponse
> = {
  id: 'freshsales_create_deal',
  name: 'Freshsales Create Deal',
  description:
    'Create a deal. Link it to an existing account by salesAccountId, or create one by salesAccountName.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_DEAL_PARAMS, ['name', 'amount']),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/deals'),
    method: 'POST',
    body: (params) => {
      const body = freshsalesDealBody(params)
      if (body.sales_account_id === undefined && body.sales_account === undefined) {
        throw new Error('Provide salesAccountId or salesAccountName')
      }
      return { deal: body }
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { deal: mapFreshworksFields(data.deal, FRESHSALES_DEAL_PROPERTIES) },
    }
  },
  outputs: {
    deal: { type: 'object', description: 'The new deal', properties: FRESHSALES_DEAL_PROPERTIES },
  },
}
