import { ErrorExtractorId } from '@/tools/error-extractors'
import { cartSummaryOutputs, readCartSummary } from '@/tools/servicenow/cart'
import { authParams } from '@/tools/servicenow/params'
import type { ServiceNowGetCartParams, ServiceNowGetCartResponse } from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const getCartTool: ToolConfig<ServiceNowGetCartParams, ServiceNowGetCartResponse> = {
  id: 'servicenow_get_cart',
  name: 'Get ServiceNow Cart',
  description:
    "Read the authenticated user's ServiceNow service catalog cart: its sys_id, subtotals, and every item in it with price, quantity, and variables.",
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
  },

  request: {
    url: (params) => `${normalizeInstanceUrl(params.instanceUrl)}/api/sn_sc/servicecatalog/cart`,
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const summary = readCartSummary(data.result)

    return {
      success: true,
      output: { ...summary, metadata: { itemCount: summary.items.length } },
    }
  },

  outputs: {
    ...cartSummaryOutputs,
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        itemCount: { type: 'number', description: 'Number of items in the cart' },
      },
    },
  },
}
