import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCardResponse, BrexCreateCardParams } from '@/tools/brex/types'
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

const DELIVERY = defineBrexKeyedSite(
  'brex_create_card',
  'a second card would be issued to the same owner, with its own spend limit'
)

/**
 * Builds `spend_controls`, which Brex requires for a `CARD`-limited (vendor)
 * card and rejects for a `USER`-limited card.
 */
function buildSpendControls(params: BrexCreateCardParams): Record<string, unknown> | undefined {
  const hasSpendFields =
    !isBlankBrexNumber(params.spendLimitAmount) ||
    Boolean(
      params.spendDuration ||
      params.lockAfterDate ||
      params.parentBudgetId ||
      params.policyId ||
      params.allowedMerchants ||
      params.blockedMerchants
    )

  if (params.limitType !== 'CARD') {
    if (hasSpendFields) {
      throw new Error('Spend controls can only be set on cards with a CARD limit type')
    }
    return undefined
  }

  if (isBlankBrexNumber(params.spendLimitAmount) || !params.spendDuration) {
    throw new Error('A spend limit amount and spend duration are required for CARD limit cards')
  }

  const allowed = toBrexMerchantDetails(params.allowedMerchants)
  const blocked = toBrexMerchantDetails(params.blockedMerchants)
  if (allowed && blocked) {
    throw new Error('Allowed merchants and blocked merchants cannot be set together')
  }

  const controls: Record<string, unknown> = {
    spend_limit: { amount: params.spendLimitAmount, currency: params.currency || 'USD' },
    spend_duration: params.spendDuration,
  }
  if (params.lockAfterDate) controls.lock_after_date = params.lockAfterDate
  if (params.parentBudgetId) controls.parent_budget_id = params.parentBudgetId
  if (params.policyId) controls.policy_id = params.policyId
  if (allowed) controls.allowed_merchant_details = allowed
  if (blocked) controls.blocked_merchant_details = blocked
  return controls
}

export const brexCreateCardTool: ToolConfig<
  BrexCreateCardParams & BrexDeliveryContextParams,
  BrexCardResponse
> = {
  id: 'brex_create_card',
  name: 'Brex Create Card',
  description:
    'Issue a new virtual or physical Brex card to a user, optionally as a vendor card with its own spend limit',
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
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the user who will own the card',
    },
    cardName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name for the card',
    },
    cardType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Card type: VIRTUAL or PHYSICAL',
    },
    limitType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Limit type: CARD for a vendor card with its own spend limit (must be VIRTUAL), or USER to draw on the owner's user limit",
    },
    spendLimitAmount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Spend limit in the smallest unit of the currency (e.g., cents for USD); required for CARD limit cards',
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
      description:
        'How often the spend limit resets: MONTHLY, QUARTERLY, YEARLY, or ONE_TIME; required for CARD limit cards',
    },
    lockAfterDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Date (YYYY-MM-DD, UTC) after which the card locks',
    },
    parentBudgetId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Budget to nest the card's new budget under (Empower accounts; defaults to the top-level budget)",
    },
    policyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the expense policy for the card',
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
    mailingAddress: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Shipping address for a physical card (required for PHYSICAL): {"line1", "line2", "city", "state", "country", "postal_code", "phone_number"}',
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
    url: () => `${BREX_API_BASE}/v2/cards`,
    method: 'POST',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const mailingAddress = parseBrexObjectParam(params.mailingAddress, 'Mailing address')
      if (params.limitType === 'CARD' && params.cardType !== 'VIRTUAL') {
        throw new Error('Cards with a CARD limit type must be VIRTUAL')
      }
      if (params.cardType === 'PHYSICAL' && !mailingAddress) {
        throw new Error('A mailing address is required for physical cards')
      }
      const body: Record<string, unknown> = {
        owner: { type: 'USER', user_id: params.userId },
        card_name: params.cardName,
        card_type: params.cardType,
        limit_type: params.limitType,
      }
      const spendControls = buildSpendControls(params)
      if (spendControls) body.spend_controls = spendControls
      if (mailingAddress) body.mailing_address = mailingAddress
      const metadata = parseBrexObjectParam(params.metadata, 'Metadata')
      if (metadata) body.metadata = metadata
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexCard(data) }
  },

  outputs: BREX_CARD_OUTPUTS,
}
