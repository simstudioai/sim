import { toRecord } from '@sim/utils/object'
import { FRESHSALES_DEAL_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_DEAL_PARAMS,
  freshsalesDealBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type { FreshsalesDealResponse, FreshsalesUpdateDealParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesIds,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { freshworksBody, mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateDealTool: ToolConfig<
  FreshsalesUpdateDealParams,
  FreshsalesDealResponse
> = {
  id: 'freshsales_update_deal',
  name: 'Freshsales Update Deal',
  description:
    'Update a deal. Only the fields given change. Use dealStageId to move it through the pipeline.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    dealId: recordIdParam('ID of the deal to update'),
    ...FRESHSALES_DEAL_PARAMS,
    removeContactIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'IDs of contacts to unlink from the deal, comma-separated',
    },
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/deals/${freshsalesId(params.dealId, 'dealId')}`),
    method: 'PUT',
    body: (params) => ({
      deal: requireChanges(
        freshworksBody({
          ...freshsalesDealBody(params),
          contacts_removed_list: freshsalesIds(params.removeContactIds, 'removeContactIds'),
        })
      ),
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { deal: mapFreshworksFields(data.deal, FRESHSALES_DEAL_PROPERTIES) },
    }
  },
  outputs: {
    deal: {
      type: 'object',
      description: 'The updated deal',
      properties: FRESHSALES_DEAL_PROPERTIES,
    },
  },
}
