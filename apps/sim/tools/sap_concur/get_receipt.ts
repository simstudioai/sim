import type { GetReceiptParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getReceiptTool: InternalToolConfig<GetReceiptParams, SapConcurResponse> = {
  id: 'sap_concur_get_receipt',
  name: 'SAP Concur Get Receipt',
  description: 'Get a single receipt by ID (GET /receipts/v4/{receiptId}).',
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
      path: `/receipts/v4/${safeUrlPathSegment(params.receiptId, 'receiptId')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Receipt detail payload',
      properties: {
        id: { type: 'string', description: 'Receipt identifier', optional: true },
        userId: { type: 'string', description: 'Owning user UUID', optional: true },
        dateTimeReceived: {
          type: 'string',
          description: 'Timestamp when the receipt was received (ISO 8601)',
          optional: true,
        },
        receipt: {
          type: 'json',
          description: 'Parsed receipt JSON object',
          optional: true,
        },
        image: {
          type: 'string',
          description: 'Receipt image URL or data reference',
          optional: true,
        },
        validationSchema: {
          type: 'string',
          description: 'Schema used to validate the receipt',
          optional: true,
        },
        self: {
          type: 'string',
          description: 'URL to this receipt resource',
          optional: true,
        },
        template: {
          type: 'string',
          description: 'URL template for receipts',
          optional: true,
        },
      },
    },
  },
}
