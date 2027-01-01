import { toRecord } from '@sim/utils/object'
import { FRESHSALES_DEAL_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_DEAL_PARAMS,
  FRESHSALES_UPSERT_PARAMS,
  freshsalesDealBody,
  freshsalesUniqueIdentifier,
} from '@/tools/freshsales/params'
import type {
  FreshsalesUpsertDealParams,
  FreshsalesUpsertDealResponse,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpsertDealTool: ToolConfig<
  FreshsalesUpsertDealParams,
  FreshsalesUpsertDealResponse
> = {
  id: 'freshsales_upsert_deal',
  name: 'Freshsales Upsert Deal',
  description:
    'Update the deal whose uniqueField matches uniqueValue, or create it when none does.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_UPSERT_PARAMS,
    ...FRESHSALES_DEAL_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/deals/upsert'),
    method: 'POST',
    body: (params) => ({
      unique_identifier: freshsalesUniqueIdentifier(params),
      deal: freshsalesDealBody(params),
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        deal: mapFreshworksFields(data.deal, FRESHSALES_DEAL_PROPERTIES),
        created: response.status === 201,
      },
    }
  },
  outputs: {
    deal: {
      type: 'object',
      description: 'The created or updated deal',
      properties: FRESHSALES_DEAL_PROPERTIES,
    },
    created: {
      type: 'boolean',
      description: 'True when a new deal was created, false when one was updated',
    },
  },
}
