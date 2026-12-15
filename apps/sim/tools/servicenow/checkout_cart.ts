import { ErrorExtractorId } from '@/tools/error-extractors'
import { cartSummaryOutputs, readCartSummary } from '@/tools/servicenow/cart'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowCheckoutCartParams,
  ServiceNowCheckoutCartResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const checkoutCartTool: ToolConfig<
  ServiceNowCheckoutCartParams,
  ServiceNowCheckoutCartResponse
> = {
  id: 'servicenow_checkout_cart',
  name: 'Check Out ServiceNow Cart',
  description:
    "Check out the authenticated user's ServiceNow cart. On an instance using one-step checkout this places the order and returns the request number and sys_id. On an instance using two-step checkout it places nothing: it returns the order summary (items, subtotals, delivery address) for review, and Submit ServiceNow Cart then places the order. ordered says which of the two happened. Fails if the cart is empty.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
  },

  request: {
    url: (params) =>
      `${normalizeInstanceUrl(params.instanceUrl)}/api/sn_sc/servicecatalog/cart/checkout`,
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)
    const requestId = readString(result, 'request_id')
    const requestNumber = readString(result, 'request_number')

    return {
      success: true,
      output: {
        requestId,
        requestNumber,
        ordered: Boolean(requestId || requestNumber),
        ...readCartSummary(data.result),
        deliveryAddress: readString(result, 'delivery_address'),
        specialInstructions: readString(result, 'special_instructions'),
        requestedFor: readString(result, 'requested_for'),
      },
    }
  },

  outputs: {
    requestId: {
      type: 'string',
      description:
        'Sys_id of the generated request. Null on two-step checkout, where nothing is ordered yet',
      nullable: true,
    },
    requestNumber: {
      type: 'string',
      description:
        'Number of the generated request, e.g. REQ0010010. Null on two-step checkout, where nothing is ordered yet',
      nullable: true,
    },
    ordered: {
      type: 'boolean',
      description:
        'Whether ServiceNow returned a request id or number. False on two-step checkout, where Submit ServiceNow Cart still has to place the order',
    },
    ...cartSummaryOutputs,
    deliveryAddress: {
      type: 'string',
      description: 'Address the cart items are delivered to (two-step checkout)',
      nullable: true,
    },
    specialInstructions: {
      type: 'string',
      description: 'Special instructions given for the order (two-step checkout)',
      nullable: true,
    },
    requestedFor: {
      type: 'string',
      description: 'Sys_id of the user the order is for (two-step checkout)',
      nullable: true,
    },
  },
}
