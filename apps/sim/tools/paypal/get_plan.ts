import { PAYPAL_PLAN_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalPlanIdParams, PaypalPlanResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGetPlanTool: ToolConfig<PaypalPlanIdParams, PaypalPlanResponse> = {
  id: 'paypal_get_plan',
  name: 'PayPal Get Plan',
  description:
    'Read a billing plan by ID, with its billing cycles, pricing and payment preferences.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    planId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Plan ID, such as P-5ML4271244454362WXNWU5NQ',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(params.domain, `/v1/billing/plans/${paypalId(params.planId, 'planId')}`),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return { success: true, output: { plan: pickPaypal(data, PAYPAL_PLAN_PROPERTIES) } }
  },
  outputs: {
    plan: { type: 'object', description: 'The plan', properties: PAYPAL_PLAN_PROPERTIES },
  },
}
