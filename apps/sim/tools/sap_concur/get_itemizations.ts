import type { GetItemizationsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getItemizationsTool: InternalToolConfig<GetItemizationsParams, SapConcurResponse> = {
  id: 'sap_concur_get_itemizations',
  name: 'SAP Concur Get Expense Itemizations',
  description:
    'Get expense itemizations (GET /expensereports/v4/users/{userId}/context/{contextType}/reports/{reportId}/expenses/{expenseId}/itemizations).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Concur user UUID',
    },
    contextType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Access context: TRAVELER (the only value the endpoint supports)',
    },
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense report ID',
    },
    expenseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expense ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType, 'contextType')}/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}/itemizations`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Array of itemizations (ReportExpenseSummary[])',
      items: {
        type: 'json',
        properties: {
          expenseId: { type: 'string', description: 'Itemization expense id', optional: true },
          expenseType: {
            type: 'json',
            description: 'Expense type {id, name, code, isDeleted}',
            optional: true,
          },
          transactionDate: {
            type: 'string',
            description: 'Transaction date (YYYY-MM-DD)',
            optional: true,
          },
          transactionAmount: { type: 'json', description: 'Transaction amount', optional: true },
          postedAmount: { type: 'json', description: 'Posted amount', optional: true },
          approvedAmount: { type: 'json', description: 'Approved amount', optional: true },
          claimedAmount: { type: 'json', description: 'Claimed amount', optional: true },
          approverAdjustedAmount: {
            type: 'json',
            description: 'Approver-adjusted amount',
            optional: true,
          },
          paymentType: { type: 'json', description: 'Payment type', optional: true },
          vendor: { type: 'json', description: 'Vendor info', optional: true },
          location: { type: 'json', description: 'Location info', optional: true },
          allocationState: {
            type: 'string',
            description: 'Allocation state',
            optional: true,
          },
          allocationSetId: {
            type: 'string',
            description: 'Allocation set identifier',
            optional: true,
          },
          attendeeCount: { type: 'number', description: 'Attendee count', optional: true },
          businessPurpose: {
            type: 'string',
            description: 'Business purpose',
            optional: true,
          },
          hasBlockingExceptions: {
            type: 'boolean',
            description: 'Has blocking exceptions',
            optional: true,
          },
          hasExceptions: {
            type: 'boolean',
            description: 'Has exceptions',
            optional: true,
          },
          hasMissingReceiptDeclaration: {
            type: 'boolean',
            description: 'Has missing-receipt declaration',
            optional: true,
          },
          isAutoCreated: { type: 'boolean', description: 'Auto-created', optional: true },
          isPersonalExpense: {
            type: 'boolean',
            description: 'Personal expense',
            optional: true,
          },
          isImageRequired: {
            type: 'boolean',
            description: 'Receipt image required',
            optional: true,
          },
          isPaperReceiptRequired: {
            type: 'boolean',
            description: 'Paper receipt required',
            optional: true,
          },
          imageCertificationStatus: {
            type: 'string',
            description: 'Receipt image certification status',
            optional: true,
          },
          receiptImageId: {
            type: 'string',
            description: 'Receipt image identifier',
            optional: true,
          },
          ereceiptImageId: {
            type: 'string',
            description: 'eReceipt image identifier',
            optional: true,
          },
          ticketNumber: { type: 'string', description: 'Ticket number', optional: true },
          exchangeRate: {
            type: 'json',
            description: 'Exchange rate {value, operation}',
            optional: true,
          },
          fuelTypeListItem: {
            type: 'json',
            description: 'Fuel type list item {id, value, isValid}',
            optional: true,
          },
          jptRouteId: {
            type: 'string',
            description: 'Japan Public Transport route id',
            optional: true,
          },
          travelAllowance: { type: 'json', description: 'Travel allowance', optional: true },
          expenseSourceIdentifiers: {
            type: 'json',
            description: 'Expense source identifiers',
            optional: true,
          },
          links: {
            type: 'array',
            description: 'HATEOAS links',
            optional: true,
            items: {
              type: 'json',
              properties: {
                rel: { type: 'string', description: 'Link relation' },
                href: { type: 'string', description: 'Link URL' },
                method: { type: 'string', description: 'HTTP method' },
                isTemplated: { type: 'boolean', description: 'Whether href is a URI template' },
              },
            },
          },
        },
      },
    },
  },
}
