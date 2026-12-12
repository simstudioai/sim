import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowSubmitCartParams,
  ServiceNowSubmitCartResponse,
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

export const submitCartTool: ToolConfig<ServiceNowSubmitCartParams, ServiceNowSubmitCartResponse> =
  {
    id: 'servicenow_submit_cart',
    name: 'Submit ServiceNow Cart',
    description:
      "Check out the authenticated user's ServiceNow cart, turning every item in it into one request. On an instance using one-step checkout this places the order and returns the request number and sys_id. On an instance using two-step checkout ServiceNow instead returns the cart order status for a second confirmation step, which this tool does not report, so the request fields come back empty. Fails if the cart is empty.",
    version: '1.0.0',
    effect: 'write',
    oauth: SERVICENOW_CREDENTIAL_OAUTH,

    params: {
      ...authParams,
    },

    request: {
      url: (params) =>
        `${normalizeInstanceUrl(params.instanceUrl)}/api/sn_sc/servicecatalog/cart/submit_order`,
      method: 'POST',
      headers: (params) => buildServiceNowHeaders(params),
    },

    transformResponse: async (response: Response) => {
      const data = await parseServiceNowResponse(response)
      const result = toRecordObject(data.result)

      return {
        success: true,
        output: {
          requestId: readString(result, 'request_id'),
          requestNumber: readString(result, 'request_number'),
          parentId: readString(result, 'parent_id'),
          parentTable: readString(result, 'parent_table'),
        },
      }
    },

    outputs: {
      requestId: {
        type: 'string',
        description: 'Sys_id of the generated request. Null on two-step checkout instances',
        nullable: true,
      },
      requestNumber: {
        type: 'string',
        description:
          'Number of the generated request, e.g. REQ0010010. Null on two-step checkout instances',
        nullable: true,
      },
      parentId: {
        type: 'string',
        description: 'Sys_id of the parent record the request was created from, if any',
        nullable: true,
      },
      parentTable: { type: 'string', description: 'Name of the parent table', nullable: true },
    },
  }
