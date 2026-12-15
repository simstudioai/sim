import { ErrorExtractorId } from '@/tools/error-extractors'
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
      "Submit the authenticated user's ServiceNow cart as an order, turning every item in it into one request, and return the request number and sys_id. On an instance using two-step checkout, call this after Check Out ServiceNow Cart to place the order. ordered is false when no request came back. Fails if the cart is empty.",
    version: '1.0.0',
    effect: 'write',
    oauth: SERVICENOW_CREDENTIAL_OAUTH,
    errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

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
      const requestId = readString(result, 'request_id')
      const requestNumber = readString(result, 'request_number')

      return {
        success: true,
        output: {
          requestId,
          requestNumber,
          ordered: Boolean(requestId || requestNumber),
          parentId: readString(result, 'parent_id'),
          parentTable: readString(result, 'parent_table'),
        },
      }
    },

    outputs: {
      requestId: {
        type: 'string',
        description: 'Sys_id of the generated request',
        nullable: true,
      },
      requestNumber: {
        type: 'string',
        description: 'Number of the generated request, e.g. REQ0010010',
        nullable: true,
      },
      parentId: {
        type: 'string',
        description: 'Sys_id of the parent record the request was created from, if any',
        nullable: true,
      },
      parentTable: { type: 'string', description: 'Name of the parent table', nullable: true },
      ordered: {
        type: 'boolean',
        description:
          'Whether ServiceNow returned a request id or number. False means the call succeeded but no request came back, so the cart may not have been ordered',
      },
    },
  }
