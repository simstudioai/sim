import { filterUndefined } from '@sim/utils/object'
import type {
  PaypalSubscriptionActionResponse,
  PaypalSubscriptionReasonParams,
} from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalText,
  paypalUrl,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

/** Activate, Suspend and Cancel Subscription take the same subscription ID and a reason. */
export function paypalSubscriptionActionTool(definition: {
  id: string
  name: string
  description: string
  action: 'activate' | 'suspend' | 'cancel'
  /** The action in the past tense, for the output descriptions. */
  done: string
  reasonRequired: boolean
  reasonDescription: string
}): ToolConfig<PaypalSubscriptionReasonParams, PaypalSubscriptionActionResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    version: '1.0.0',
    effect: 'write',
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
      reason: {
        type: 'string',
        required: definition.reasonRequired,
        visibility: 'user-or-llm',
        description: definition.reasonDescription,
      },
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v1/billing/subscriptions/${paypalId(params.subscriptionId, 'subscriptionId')}/${definition.action}`
        ),
      method: 'POST',
      headers: (params) => paypalHeaders(params),
      body: (params) => filterUndefined({ reason: paypalText(params.reason) }),
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: { subscriptionId: String(params?.subscriptionId ?? '').trim(), success: true },
    }),
    outputs: {
      subscriptionId: { type: 'string', description: `ID of the subscription ${definition.done}` },
      success: {
        type: 'boolean',
        description: `Whether PayPal ${definition.done} the subscription`,
      },
    },
  }
}
