import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexGetVendorResponse, BrexUpdateVendorParams } from '@/tools/brex/types'
import { BREX_VENDOR_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  mapBrexVendor,
  parseBrexArrayParam,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * The only site here whose duplicate is harmless on its own: a PUT that sets the
 * same fields to the same values converges. It is declared `keyed` rather
 * than `converge` because it does put a token on the wire — the two classes
 * carry identical retry policy, so this records what is actually sent without
 * changing behavior.
 */
const DELIVERY = defineBrexKeyedSite(
  'brex_update_vendor',
  'nothing user-visible — the same vendor fields are set to the same values'
)

export const brexUpdateVendorTool: ToolConfig<
  BrexUpdateVendorParams & BrexDeliveryContextParams,
  BrexGetVendorResponse
> = {
  id: 'brex_update_vendor',
  name: 'Brex Update Vendor',
  description: 'Update an existing vendor in the Brex account',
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
    vendorId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the vendor to update',
    },
    companyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name for the vendor',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New email address for the vendor',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New phone number for the vendor',
    },
    beneficiaryName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New beneficiary name for the vendor',
    },
    paymentAccounts: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payment accounts as a JSON array of {"details": {...}} objects, where details.type is ACH (routing_number, account_number, account_type CHECKING/SAVING, account_class BUSINESS/PERSONAL), DOMESTIC_WIRE (routing_number, account_number, address), or CHEQUE (mailing_address, recipient_name) (send the full payload for each payment account being updated)',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v1/vendors/${safeUrlPathSegment(params.vendorId, 'vendorId')}`,
    method: 'PUT',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      if (params.companyName) body.company_name = params.companyName
      if (params.email) body.email = params.email
      if (params.phone) body.phone = params.phone
      if (params.beneficiaryName) body.beneficiary_name = params.beneficiaryName
      const paymentAccounts = parseBrexArrayParam(params.paymentAccounts, 'Payment accounts')
      if (paymentAccounts) body.payment_accounts = paymentAccounts
      if (Object.keys(body).length === 0) {
        throw new Error(
          'At least one of company name, email, phone, beneficiary name, or payment accounts must be provided to update the vendor'
        )
      }
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexVendor(data) }
  },

  outputs: BREX_VENDOR_OUTPUTS,
}
