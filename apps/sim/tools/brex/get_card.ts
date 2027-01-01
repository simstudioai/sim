import type { BrexCardResponse, BrexGetCardParams } from '@/tools/brex/types'
import { BREX_CARD_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexCard, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetCardTool: ToolConfig<BrexGetCardParams, BrexCardResponse> = {
  id: 'brex_get_card',
  name: 'Brex Get Card',
  description: 'Get a Brex card by its ID, including status, spend controls, and owner',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    cardId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the card to fetch',
    },
  },

  request: {
    url: (params) => `${BREX_API_BASE}/v2/cards/${safeUrlPathSegment(params.cardId, 'cardId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexCard(data) }
  },

  outputs: BREX_CARD_OUTPUTS,
}
