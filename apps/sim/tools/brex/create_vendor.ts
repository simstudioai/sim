import {
  type BrexDeliveryContextParams,
  brexIdempotencyHeader,
  defineBrexKeyedSite,
} from '@/tools/brex/idempotency'
import type { BrexCreateVendorParams, BrexGetVendorResponse } from '@/tools/brex/types'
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

const DELIVERY = defineBrexKeyedSite(
  'brex_create_vendor',
  'a second vendor with the same details would appear, and Brex rejects a duplicate company name'
)

export const brexCreateVendorTool: ToolConfig<
  BrexCreateVendorParams & BrexDeliveryContextParams,
  BrexGetVendorResponse
> = {
  id: 'brex_create_vendor',
  name: 'Brex Create Vendor',
  description: 'Create a new vendor in the Brex account',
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
    companyName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name for the vendor (must be unique)',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address for the vendor',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone number for the vendor',
    },
    paymentAccounts: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Payment accounts as a JSON array of {"details": {...}} objects, where details.type is ACH (routing_number, account_number, account_type CHECKING/SAVING, account_class BUSINESS/PERSONAL), DOMESTIC_WIRE (routing_number, account_number, address), or CHEQUE (mailing_address, recipient_name)',
    },
  },

  request: {
    url: () => `${BREX_API_BASE}/v1/vendors`,
    method: 'POST',
    headers: (params) => ({
      ...buildBrexHeaders(params.apiKey),
      ...brexIdempotencyHeader(DELIVERY, params),
    }),
    body: (params) => {
      const body: Record<string, unknown> = { company_name: params.companyName }
      if (params.email) body.email = params.email
      if (params.phone) body.phone = params.phone
      const paymentAccounts = parseBrexArrayParam(params.paymentAccounts, 'Payment accounts')
      if (paymentAccounts) body.payment_accounts = paymentAccounts
      return body
    },
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexVendor(data) }
  },

  outputs: BREX_VENDOR_OUTPUTS,
}
