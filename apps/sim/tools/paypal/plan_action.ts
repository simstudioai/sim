import type { PaypalPlanActionResponse, PaypalPlanIdParams } from '@/tools/paypal/types'
import {
  PAYPAL_AUTH_PARAMS,
  PAYPAL_ERROR_EXTRACTOR,
  PAYPAL_OAUTH,
  PAYPAL_WRITE,
  paypalHeaders,
  paypalId,
  paypalUrl,
} from '@/tools/paypal/utils'
import type { ToolConfig } from '@/tools/types'

/** Activate and Deactivate Plan take only the plan ID and send no body. */
export function paypalPlanActionTool(definition: {
  id: string
  name: string
  description: string
  action: 'activate' | 'deactivate'
}): ToolConfig<PaypalPlanIdParams, PaypalPlanActionResponse> {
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
      planId: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Plan ID' },
    },
    request: {
      ...PAYPAL_WRITE,
      url: (params) =>
        paypalUrl(
          params.domain,
          `/v1/billing/plans/${paypalId(params.planId, 'planId')}/${definition.action}`
        ),
      method: 'POST',
      headers: (params) => paypalHeaders(params),
    },
    transformResponse: async (_response, params) => ({
      success: true,
      output: { planId: String(params?.planId ?? '').trim(), success: true },
    }),
    outputs: {
      planId: { type: 'string', description: `ID of the plan ${definition.action}d` },
      success: { type: 'boolean', description: `Whether PayPal ${definition.action}d the plan` },
    },
  }
}
