import type { GetSpendDocumentReceiptParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
  trimRequired,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getSpendDocumentReceiptTool: InternalToolConfig<
  GetSpendDocumentReceiptParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_spend_document_receipt',
  name: 'SAP Concur Get Spend Document Receipt',
  description:
    'Get a receipt from Spend Documents v4, the successor to Receipts v4 (GET /spend-documents/v4/receipts/{receiptId}, or GET /spend-documents/v4/receipts?imageId=&companyId=). Returns metadata, eReceipt data, and document download links.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    receiptId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Receipt UUID. Provide this, or imageId and companyId',
    },
    imageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Image ID of the receipt (e.g. an expense receiptImageId). Used with companyId when receiptId is empty',
    },
    companyId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Company UUID. Used with imageId when receiptId is empty',
    },
  },
  operation: {
    input: (params) => {
      if (params.receiptId?.trim()) {
        return {
          ...baseSapConcurInput(params),
          path: `/spend-documents/v4/receipts/${safeUrlPathSegment(params.receiptId, 'receiptId')}`,
          method: 'GET',
        }
      }
      return {
        ...baseSapConcurInput(params),
        path: '/spend-documents/v4/receipts',
        method: 'GET',
        query: {
          imageId: trimRequired(params.imageId, 'imageId (or receiptId)'),
          companyId: trimRequired(params.companyId, 'companyId (or receiptId)'),
        },
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Spend Documents receipt',
      properties: {
        metadata: {
          type: 'json',
          description: 'Receipt metadata',
          properties: {
            id: { type: 'string', description: 'Receipt UUID', optional: true },
            userId: { type: 'string', description: 'Owner user UUID', optional: true },
            companyId: { type: 'string', description: 'Company UUID', optional: true },
            imageId: { type: 'string', description: 'Imaging service image ID', optional: true },
            forwardId: {
              type: 'string',
              description: 'Client-provided forward ID',
              optional: true,
            },
            dateTimeReceived: {
              type: 'string',
              description: 'When the receipt was uploaded',
              optional: true,
            },
            status: {
              type: 'string',
              description: 'accepted, processing, processed, or failed',
              optional: true,
            },
            feature: {
              type: 'string',
              description: 'simpleReceipt or eReceipt',
              optional: true,
            },
            category: {
              type: 'string',
              description:
                'eReceipt category: general, groundTransport, lodge, air, carRental, rail',
              optional: true,
            },
            origin: {
              type: 'string',
              description: 'web, mobile, email, vendor, or partner',
              optional: true,
            },
            captureMethod: {
              type: 'string',
              description: 'upload or cameraCapture',
              optional: true,
            },
            provider: { type: 'string', description: 'user or vendor', optional: true },
            complianceCountryCode: {
              type: 'string',
              description: 'Compliance country code',
              optional: true,
            },
            compliance: { type: 'json', description: 'Compliance information', optional: true },
            entityId: { type: 'string', description: 'Entity code', optional: true },
          },
        },
        receiptData: {
          type: 'json',
          description:
            'eReceipt transaction data (transactionDateTime, amount, vendor, paymentTypes, lineItems, taxes, tripDetails, ...). Absent for simple receipts',
          optional: true,
        },
        documents: {
          type: 'array',
          description: 'Stored document representations',
          optional: true,
          items: {
            type: 'json',
            properties: {
              representation: {
                type: 'string',
                description: 'display, compliance, or original',
                optional: true,
              },
              type: { type: 'string', description: 'File type', optional: true },
              name: { type: 'string', description: 'File name', optional: true },
              renderable: {
                type: 'boolean',
                description: 'Whether the document can be rendered in a UI',
                optional: true,
              },
              href: { type: 'string', description: 'Download URL', optional: true },
            },
          },
        },
      },
    },
  },
}
