import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCardResponse, BrexUpdateCardParams } from '@/tools/brex/types'
import { BREX_CARD_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  isBlankBrexNumber,
  mapBrexCard,
  parseBrexJson,
  parseBrexObjectParam,
  toBrexMerchantDetails,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const DELIVERY = defineBrexKeyedSite(
  'brex_update_card',
  'nothing user-visible — the same card fields are set to the same values'
)

export const brexUpdateCardTool: ToolConfig<
  BrexUpdateCardParams & BrexDeliveryContextParams,
  BrexCardResponse
> = {
  id: 'brex_update_card',
  name: 'Brex Update Card',
  description:
    "Update a Brex vendor card's spend limit, reset period, lock date, merchant controls, or metadata",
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
      description: 'ID of the vendor card to update',
    },
    spendLimitAmount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'New spend limit in the smallest unit of the currency (e.g., cents for USD)',
    },
    currency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO 4217 currency code for the spend limit (defaults to USD)',
    },
    spendDuration: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'How often the spend limit resets: MONTHLY, QUARTERLY, YEARLY, or ONE_TIME',
    },
    lockAfterDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date (YYYY-MM-DD, UTC) after which the card locks',
    },
    allowedMerchants: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated merchant names the card may be used at (max 50; cannot be combined with blocked merchants)',
    },
    blockedMerchants: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated merchant names the card is blocked at (max 50; cannot be combined with allowed merchants)',
    },
    metadata: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Key-value string pairs to store on the card (max 50 keys; no personal or sensitive data)',
    },
  },

  request: {
    url: (params) => `${BREX_API_BASE}/v2/cards/${safeUrlPathSegment(params.cardId, 'cardId')}`,
    method: 'PUT',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const allowed = toBrexMerchantDetails(params.allowedMerchants)
      const blocked = toBrexMerchantDetails(params.blockedMerchants)
      if (allowed && blocked) {
        throw new Error('Allowed merchants and blocked merchants cannot be set together')
      }
      const controls: Record<string, unknown> = {}
      if (!isBlankBrexNumber(params.spendLimitAmount)) {
        controls.spend_limit = {
          amount: params.spendLimitAmount,
          currency: params.currency || 'USD',
        }
      }
      if (params.spendDuration) controls.spend_duration = params.spendDuration
      if (params.lockAfterDate) controls.lock_after_date = params.lockAfterDate
      if (allowed) controls.allowed_merchant_details = allowed
      if (blocked) controls.blocked_merchant_details = blocked

      const body: Record<string, unknown> = {}
      if (Object.keys(controls).length > 0) body.spend_controls = controls
      const metadata = parseBrexObjectParam(params.metadata, 'Metadata')
      if (metadata) body.metadata = metadata
      if (Object.keys(body).length === 0) {
        throw new Error('Provide at least one spend control or metadata field to update the card')
      }
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexCard(data) }
  },

  outputs: BREX_CARD_OUTPUTS,
}
