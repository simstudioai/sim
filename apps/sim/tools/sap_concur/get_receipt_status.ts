import type { GetReceiptStatusParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getReceiptStatusTool: InternalToolConfig<GetReceiptStatusParams, SapConcurResponse> = {
  id: 'sap_concur_get_receipt_status',
  name: 'SAP Concur Get Receipt Status',
  description: 'Get receipt processing status (GET /receipts/v4/status/{receiptId}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    receiptId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Receipt ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/receipts/v4/status/${safeUrlPathSegment(params.receiptId, 'receiptId')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Receipt status payload',
      properties: {
        status: {
          type: 'string',
          description: 'Processing status: ACCEPTED, PROCESSING, PROCESSED, or FAILED',
          optional: true,
        },
        logs: {
          type: 'array',
          description: 'Array of log entries',
          optional: true,
          items: {
            type: 'json',
            properties: {
              logLevel: { type: 'string', description: 'Log level', optional: true },
              message: { type: 'string', description: 'Log message', optional: true },
              timestamp: { type: 'string', description: 'Log timestamp', optional: true },
            },
          },
        },
      },
    },
  },
}
