import type { ListPaymentRequestsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listPaymentRequestsTool: InternalToolConfig<
  ListPaymentRequestsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_payment_requests',
  name: 'SAP Concur List Payment Requests',
  description:
    'List invoice (payment request) digests matching the search criteria (GET /api/v3.0/invoice/paymentrequestdigests).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of invoices to return per page (default 1000)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Start of the page. The previous response returns NextPage as a full URI; pass the value of its offset query parameter here',
    },
    approvalStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Invoice approval status code (codes come from GET /invoice/localizeddata)',
    },
    paymentStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Invoice payment status code (codes come from GET /invoice/localizeddata)',
    },
    vendorInvoiceNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Vendor invoice number',
    },
    payMethodType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Payment method type (types come from GET /invoice/localizeddata)',
    },
    createDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices created before this date (YYYY-MM-DD)',
    },
    createDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices created after this date (YYYY-MM-DD)',
    },
    userDefinedDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices whose user-defined invoice date is before this date (YYYY-MM-DD)',
    },
    userDefinedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices whose user-defined invoice date is after this date (YYYY-MM-DD)',
    },
    submitDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices submitted before this date (YYYY-MM-DD)',
    },
    submitDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices submitted after this date (YYYY-MM-DD)',
    },
    paidDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices paid before this date (YYYY-MM-DD)',
    },
    paidDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices paid after this date (YYYY-MM-DD)',
    },
    lastModifiedDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices last modified before this date (YYYY-MM-DD)',
    },
    lastModifiedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices last modified after this date (YYYY-MM-DD)',
    },
    extractedDateBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices extracted before this date (YYYY-MM-DD)',
    },
    extractedDateAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only invoices extracted after this date (YYYY-MM-DD)',
    },
  },
  operation: {
    input: (params) => {
      const query = buildListQuery({
        limit: params.limit,
        offset: params.offset,
        approvalStatus: params.approvalStatus,
        paymentStatus: params.paymentStatus,
        vendorInvoiceNumber: params.vendorInvoiceNumber,
        payMethodType: params.payMethodType,
        createDateBefore: params.createDateBefore,
        createDateAfter: params.createDateAfter,
        userDefinedDateBefore: params.userDefinedDateBefore,
        userDefinedDateAfter: params.userDefinedDateAfter,
        submitDateBefore: params.submitDateBefore,
        submitDateAfter: params.submitDateAfter,
        paidDateBefore: params.paidDateBefore,
        paidDateAfter: params.paidDateAfter,
        lastModifiedDateBefore: params.lastModifiedDateBefore,
        lastModifiedDateAfter: params.lastModifiedDateAfter,
        extractedDateBefore: params.extractedDateBefore,
        extractedDateAfter: params.extractedDateAfter,
      })
      return {
        ...baseSapConcurInput(params),
        path: '/api/v3.0/invoice/paymentrequestdigests',
        method: 'GET',
        ...(Object.keys(query).length > 0 ? { query } : {}),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Payment request digests collection',
      properties: {
        Items: {
          type: 'array',
          description: 'Invoice digests on this page',
          optional: true,
          items: {
            type: 'json',
            properties: {
              ID: { type: 'string', description: 'Digest ID', optional: true },
              URI: { type: 'string', description: 'Digest resource URI', optional: true },
              PaymentRequestId: {
                type: 'string',
                description: 'ID of the invoice this digest summarizes',
                optional: true,
              },
              PaymentRequestUri: {
                type: 'string',
                description: 'URI of the invoice this digest summarizes',
                optional: true,
              },
              InvoiceNumber: { type: 'string', description: 'Invoice number', optional: true },
              VendorName: { type: 'string', description: 'Vendor name', optional: true },
              Total: { type: 'string', description: 'Invoice total amount', optional: true },
              CurrencyCode: {
                type: 'string',
                description: 'ISO 4217 invoice currency code',
                optional: true,
              },
              ApprovalStatusCode: {
                type: 'string',
                description: 'Invoice approval status code',
                optional: true,
              },
              PaymentStatusCode: {
                type: 'string',
                description: 'Invoice payment status code',
                optional: true,
              },
              PaymentMethod: {
                type: 'string',
                description: 'Payment method type',
                optional: true,
              },
              OwnerLoginID: {
                type: 'string',
                description: 'Login ID of the invoice owner',
                optional: true,
              },
              OwnerName: {
                type: 'string',
                description: 'Name of the invoice owner',
                optional: true,
              },
              CreateDate: { type: 'string', description: 'Creation date', optional: true },
              UserDefinedDate: {
                type: 'string',
                description: 'Invoice date assigned by the user',
                optional: true,
              },
              PaidDate: {
                type: 'string',
                description:
                  'Date the invoice journal entries were extracted to the financial system',
                optional: true,
              },
              LastModifiedDate: {
                type: 'string',
                description: 'Last modified date',
                optional: true,
              },
              ExtractedDate: { type: 'string', description: 'Extraction date', optional: true },
              IsDeleted: {
                type: 'boolean',
                description: 'Whether the invoice has been deleted',
                optional: true,
              },
            },
          },
        },
        NextPage: {
          type: 'string',
          description: 'URI of the next page of results, if any',
          optional: true,
        },
        TotalCount: {
          type: 'number',
          description: 'Total number of matching invoices',
          optional: true,
        },
      },
    },
  },
}
