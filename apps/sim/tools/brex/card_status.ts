import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCardResponse, BrexChangeCardStatusParams } from '@/tools/brex/types'
import { BREX_CARD_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexCard, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Lock and Terminate Card take the same card ID and reason, and notify the card owner. */
export function brexCardStatusTool(definition: {
  id: string
  name: string
  description: string
  action: 'lock' | 'terminate'
  /** The action as a noun, for the delivery declaration. */
  noun: string
}): ToolConfig<BrexChangeCardStatusParams & BrexDeliveryContextParams, BrexCardResponse> {
  const delivery = defineBrexKeyedSite(
    definition.id,
    `the ${definition.noun} would be sent again and the card owner notified of it a second time`
  )
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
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
        description: `ID of the card to ${definition.action}`,
      },
      reason: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Reason for the change (CARD_DAMAGED, CARD_LOST, CARD_NOT_RECEIVED, DO_NOT_NEED_PHYSICAL_CARD, DO_NOT_NEED_VIRTUAL_CARD, FRAUD, OTHER)',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Free-text description of the reason',
      },
    },

    request: {
      url: (params) =>
        `${BREX_API_BASE}/v2/cards/${safeUrlPathSegment(params.cardId, 'cardId')}/${definition.action}`,
      method: 'POST',
      headers: (params) => ({
        ...buildBrexHeaders(params.apiKey),
        ...brexIdempotencyHeader(delivery, params),
      }),
      body: (params) => {
        const body: Record<string, unknown> = { reason: params.reason }
        if (params.description) body.description = params.description
        return body
      },
    },

    transformResponse: async (response) => {
      const data = await parseBrexJson(response)
      return { success: true, output: mapBrexCard(data) }
    },

    outputs: BREX_CARD_OUTPUTS,
  }
}
