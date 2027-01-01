import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCardResponse, BrexGetCardParams } from '@/tools/brex/types'
import { BREX_CARD_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexCard, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const DELIVERY = defineBrexKeyedSite(
  'brex_unlock_card',
  'nothing user-visible — the card ends up unlocked either way'
)

export const brexUnlockCardTool: ToolConfig<
  BrexGetCardParams & BrexDeliveryContextParams,
  BrexCardResponse
> = {
  id: 'brex_unlock_card',
  name: 'Brex Unlock Card',
  description: 'Unlock a locked Brex card',
  version: '1.0.0',
  effect: 'write',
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
      description: 'ID of the card to unlock',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v2/cards/${safeUrlPathSegment(params.cardId, 'cardId')}/unlock`,
    method: 'POST',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexCard(data) }
  },

  outputs: BREX_CARD_OUTPUTS,
}
