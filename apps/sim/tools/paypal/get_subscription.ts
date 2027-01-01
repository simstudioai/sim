import { PAYPAL_SUBSCRIPTION_PROPERTIES } from '@/tools/paypal/outputs'
import type { PaypalGetSubscriptionParams, PaypalSubscriptionResponse } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_READ,
  paypalId,
  paypalList,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

export const paypalGetSubscriptionTool: ToolConfig<
  PaypalGetSubscriptionParams,
  PaypalSubscriptionResponse
> = {
  id: 'paypal_get_subscription',
  name: 'PayPal Get Subscription',
  description:
    'Read a subscription by ID, with its status, subscriber, next billing time, outstanding balance and failed payment count.',
  version: '1.0.0',
  effect: 'read',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    subscriptionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Subscription ID, such as I-BW452GLLEP1G',
    },
    fields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Extra details, comma-separated: last_failed_payment, plan',
    },
  },
  request: {
    ...PAYPAL_READ,
    url: (params) =>
      paypalUrl(
        params.domain,
        `/v1/billing/subscriptions/${paypalId(params.subscriptionId, 'subscriptionId')}`,
        { fields: paypalList(params.fields)?.join(',') }
      ),
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: { subscription: pickPaypal(data, PAYPAL_SUBSCRIPTION_PROPERTIES) },
    }
  },
  outputs: {
    subscription: {
      type: 'object',
      description: 'The subscription',
      properties: PAYPAL_SUBSCRIPTION_PROPERTIES,
    },
  },
}
