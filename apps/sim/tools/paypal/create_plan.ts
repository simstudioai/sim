import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_PLAN_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalCreatePlanParams, PaypalPlanResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalBoolean,
  paypalHeaders,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonArray, readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

export const paypalCreatePlanTool: ToolConfig<PaypalCreatePlanParams, PaypalPlanResponse> = {
  id: 'paypal_create_plan',
  name: 'PayPal Create Plan',
  description:
    'Create a subscription billing plan for a catalog product, with its trial and regular billing cycles and prices.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Catalog product ID the plan bills for',
    },
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Plan name' },
    billingCycles: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Up to two trial cycles and one regular cycle: [{"frequency": {"interval_unit": "MONTH", "interval_count": 1}, "tenure_type": "REGULAR", "sequence": 1, "total_cycles": 0, "pricing_scheme": {"fixed_price": {"value": "10.00", "currency_code": "USD"}}}]. total_cycles 0 bills until cancelled',
    },
    paymentPreferences: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Payment preferences, such as {"auto_bill_outstanding": true, "setup_fee": {"value": "0", "currency_code": "USD"}, "setup_fee_failure_action": "CONTINUE", "payment_failure_threshold": 3}',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Initial status: ACTIVE (default) or CREATED',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Plan description',
    },
    taxes: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tax, such as {"percentage": "10", "inclusive": false}',
    },
    quantitySupported: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether subscribers can choose a quantity',
    },
    ...paypalRequestIdParam('PayPal keeps keys for 72 hours.'),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) => paypalUrl(params.domain, '/v1/billing/plans'),
    method: 'POST',
    headers: (params) =>
      paypalHeaders(params, { representation: true, requestId: params.requestId }),
    body: (params) => {
      const status = paypalText(params.status)?.toUpperCase()
      if (status && status !== 'ACTIVE' && status !== 'CREATED') {
        throw new Error('status must be ACTIVE or CREATED')
      }
      const billingCycles = readJsonArray(
        params.billingCycles,
        'billingCycles must be a JSON array'
      )
      if (!billingCycles?.length) throw new Error('billingCycles must list at least one cycle')
      const paymentPreferences = readJsonObject(
        params.paymentPreferences,
        'paymentPreferences must be a JSON object'
      )
      if (!paymentPreferences) throw new Error('paymentPreferences is required')
      return filterUndefined({
        product_id: paypalText(params.productId),
        name: paypalText(params.name),
        status,
        description: paypalText(params.description),
        billing_cycles: billingCycles,
        payment_preferences: paymentPreferences,
        taxes: readJsonObject(params.taxes, 'taxes must be a JSON object'),
        quantity_supported: paypalBoolean(params.quantitySupported),
      })
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { plan: pickPaypal(data, PAYPAL_PLAN_PROPERTIES) } }
  },
  outputs: {
    plan: { type: 'object', description: 'The new plan', properties: PAYPAL_PLAN_PROPERTIES },
  },
}
