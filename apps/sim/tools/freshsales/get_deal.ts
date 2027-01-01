import { toRecord } from '@sim/utils/object'
import { FRESHSALES_DEAL_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesDealIdParams, FreshsalesDealResponse } from '@/tools/freshsales/types'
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

export const freshsalesGetDealTool: ToolConfig<FreshsalesDealIdParams, FreshsalesDealResponse> = {
  id: 'freshsales_get_deal',
  name: 'Freshsales Get Deal',
  description: 'Get a deal by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    dealId: recordIdParam('Deal ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(params.domain, `/deals/${freshsalesId(params.dealId, 'dealId')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { deal: mapFreshworksFields(data.deal, FRESHSALES_DEAL_PROPERTIES) },
    }
  },
  outputs: {
    deal: { type: 'object', description: 'The deal', properties: FRESHSALES_DEAL_PROPERTIES },
  },
}
