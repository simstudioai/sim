import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCreateTransferParams, BrexGetTransferResponse } from '@/tools/brex/types'
import { BREX_TRANSFER_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexTransfer, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

const DELIVERY = defineBrexKeyedSite(
  'brex_create_transfer',
  'the vendor would be paid twice and the money would leave the cash account again'
)

export const brexCreateTransferTool: ToolConfig<
  BrexCreateTransferParams & BrexDeliveryContextParams,
  BrexGetTransferResponse
> = {
  id: 'brex_create_transfer',
  name: 'Brex Create Transfer',
  description: 'Create a money transfer from a Brex cash account to a vendor',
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
    cashAccountId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'ID of the Brex cash account to send the transfer from (found via the /accounts endpoint)',
    },
    vendorPaymentInstrumentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "ID of the vendor's payment instrument to send the transfer to (from the vendor's payment_accounts)",
    },
    amount: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Amount to transfer, in the smallest unit of the currency (e.g., cents for USD)',
    },
    currency: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ISO 4217 currency code (defaults to USD)',
    },
    description: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Description of the transfer for internal use (not exposed externally)',
    },
    externalMemo: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'External memo shown to the recipient (max 90 characters for ACH/Wire, 40 for Cheque)',
    },
    approvalType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set to MANUAL to require cash admin approval before the transfer is sent',
    },
    isPproEnabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Enable Principal Protection (PPRO) to have Brex cover intermediary/receiving bank fees (international wires only)',
    },
  },

  request: {
    url: () => `${BREX_API_BASE}/v1/transfers`,
    method: 'POST',
    /**
     * The `Idempotency-Key` must be the *same* on every delivery of one
     * instruction, not fresh per attempt — it is what lets Brex recognize a
     * resend and collapse it. A fresh value per request build is the inverse of
     * the header's purpose: it makes each of the three retry layers above the
     * transport look like a brand-new transfer.
     */
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const body: Record<string, unknown> = {
        counterparty: {
          type: 'VENDOR',
          payment_instrument_id: params.vendorPaymentInstrumentId,
        },
        amount: {
          amount: params.amount,
          currency: params.currency || 'USD',
        },
        description: params.description,
        external_memo: params.externalMemo,
        originating_account: {
          type: 'BREX_CASH',
          id: params.cashAccountId,
        },
      }
      if (params.approvalType) body.approval_type = params.approvalType
      if (params.isPproEnabled !== undefined) body.is_ppro_enabled = params.isPproEnabled
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexTransfer(data) }
  },

  outputs: BREX_TRANSFER_OUTPUTS,
}
