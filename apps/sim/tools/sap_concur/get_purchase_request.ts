import type { GetPurchaseRequestParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getPurchaseRequestTool: InternalToolConfig<
  GetPurchaseRequestParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_purchase_request',
  name: 'SAP Concur Get Purchase Request',
  description: 'Get a purchase request by ID (GET /purchaserequest/v4/purchaserequests/{id}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    purchaseRequestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Purchase request ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/purchaserequest/v4/purchaserequests/${safeUrlPathSegment(params.purchaseRequestId, 'purchaseRequestId')}`,
      method: 'GET',
      query: { mode: 'COMPACT' },
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Purchase request detail payload',
      properties: {
        purchaseRequestId: {
          type: 'string',
          description: 'Unique identifier of the purchase request',
          optional: true,
        },
        purchaseRequestNumber: {
          type: 'string',
          description: 'Human-readable purchase request number',
          optional: true,
        },
        purchaseRequestQueueStatus: {
          type: 'string',
          description: 'Queue status of the purchase request',
          optional: true,
        },
        purchaseRequestWorkflowStatus: {
          type: 'string',
          description: 'Workflow status of the purchase request',
          optional: true,
        },
        purchaseOrders: {
          type: 'array',
          description: 'Purchase orders generated from the request',
          optional: true,
          items: {
            type: 'json',
            properties: {
              purchaseOrderNumber: {
                type: 'string',
                description: 'Purchase order number',
                optional: true,
              },
            },
          },
        },
        purchaseRequestExceptions: {
          type: 'array',
          description: 'Exceptions raised on the purchase request',
          optional: true,
          items: {
            type: 'json',
            properties: {
              eventCode: { type: 'string', description: 'Event code', optional: true },
              exceptionCode: {
                type: 'string',
                description: 'Exception code',
                optional: true,
              },
              isCleared: {
                type: 'boolean',
                description: 'Whether the exception has been cleared',
                optional: true,
              },
              prExceptionId: {
                type: 'string',
                description: 'Identifier of the exception record',
                optional: true,
              },
              message: {
                type: 'string',
                description: 'Exception message',
                optional: true,
              },
            },
          },
        },
      },
    },
  },
}
