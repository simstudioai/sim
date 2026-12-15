import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowEmptyCartParams,
  ServiceNowEmptyCartResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const emptyCartTool: ToolConfig<ServiceNowEmptyCartParams, ServiceNowEmptyCartResponse> = {
  id: 'servicenow_empty_cart',
  name: 'Empty ServiceNow Cart',
  description:
    "Delete a ServiceNow service catalog cart and everything in it. Emptying another user's cart needs the admin or catalog_admin role.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    cartId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the cart to empty, as returned by Get ServiceNow Cart.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/sn_sc/servicecatalog/cart/${safeUrlPathSegment(params.cartId, 'cartId')}/empty`
    },
    method: 'DELETE',
    headers: (params) => buildServiceNowHeaders(params),
  },

  /** Success is `204 No Content`. */
  transformResponse: async (_response: Response, params?: ServiceNowEmptyCartParams) => {
    return {
      success: true,
      output: { emptied: true, cartId: params?.cartId?.trim() ?? '' },
    }
  },

  outputs: {
    emptied: { type: 'boolean', description: 'Whether the cart was emptied and deleted' },
    cartId: { type: 'string', description: 'Sys_id of the cart that was emptied' },
  },
}
