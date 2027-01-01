import { filterUndefined } from '@sim/utils/object'
import { PAYPAL_SUBSCRIPTION_PROPERTIES } from '@/tools/paypal/outputs'
import type {
  PaypalCreateSubscriptionParams,
  PaypalCreateSubscriptionResponse,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalLinkHref,
  paypalRequestIdParam,
  paypalText,
  paypalUrl,
  pickPaypal,
  readPaypalJson,
} from '@/tools/paypal/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

export const paypalCreateSubscriptionTool: ToolConfig<
  PaypalCreateSubscriptionParams,
  PaypalCreateSubscriptionResponse
> = {
  id: 'paypal_create_subscription',
  name: 'PayPal Create Subscription',
  description:
    'Create a subscription to an active plan. It starts as APPROVAL_PENDING; send the subscriber to the approve link to start billing.',
  version: '1.0.0',
  effect: 'write',
  oauth: PAYPAL_OAUTH,
  errorExtractor: PAYPAL_ERROR_EXTRACTOR,
  params: {
    ...PAYPAL_AUTH_PARAMS,
    planId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of an ACTIVE plan',
    },
    quantity: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Quantity, for a plan that supports quantities',
    },
    startTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When billing starts, such as 2025-02-01T00:00:00Z. Defaults to now',
    },
    customId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Your reference, such as a customer or invoice ID',
    },
    subscriber: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Subscriber details, such as {"name": {"given_name": "Ada", "surname": "Lovelace"}, "email_address": "ada@example.com"}',
    },
    returnUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Where PayPal sends the subscriber after approving. Needs cancelUrl too',
    },
    cancelUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Where PayPal sends the subscriber after cancelling. Needs returnUrl too',
    },
    brandName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Business name shown on the PayPal approval page. Needs returnUrl and cancelUrl',
    },
    ...paypalRequestIdParam('PayPal keeps keys for 72 hours.'),
  },
  request: {
    ...PAYPAL_WRITE,
    url: (params) => paypalUrl(params.domain, '/v1/billing/subscriptions'),
    method: 'POST',
    headers: (params) =>
      paypalHeaders(params, { representation: true, requestId: params.requestId }),
    body: (params) => {
      const applicationContext = filterUndefined({
        brand_name: paypalText(params.brandName),
        return_url: paypalText(params.returnUrl),
        cancel_url: paypalText(params.cancelUrl),
      })
      const hasContext = Object.keys(applicationContext).length > 0
      if (hasContext && (!applicationContext.return_url || !applicationContext.cancel_url)) {
        throw new Error('returnUrl and cancelUrl must be given together')
      }
      return filterUndefined({
        plan_id: paypalText(params.planId),
        quantity: paypalText(params.quantity),
        start_time: paypalText(params.startTime),
        custom_id: paypalText(params.customId),
        subscriber: readJsonObject(params.subscriber, 'subscriber must be a JSON object'),
        application_context: hasContext ? applicationContext : undefined,
      })
    },
  },
  transformResponse: async (response) => {
    const data = await readPaypalJson(response)
    return {
      success: true,
      output: {
        subscription: pickPaypal(data, PAYPAL_SUBSCRIPTION_PROPERTIES),
        approveUrl: paypalLinkHref(data.links, 'approve'),
      },
    }
  },
  outputs: {
    subscription: {
      type: 'object',
      description: 'The new subscription',
      properties: PAYPAL_SUBSCRIPTION_PROPERTIES,
    },
    approveUrl: {
      type: 'string',
      description: 'Link to send the subscriber to so they can approve the subscription',
      nullable: true,
    },
  },
}
