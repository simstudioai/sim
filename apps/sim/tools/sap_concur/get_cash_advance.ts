import type { GetCashAdvanceParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getCashAdvanceTool: InternalToolConfig<GetCashAdvanceParams, SapConcurResponse> = {
  id: 'sap_concur_get_cash_advance',
  name: 'SAP Concur Get Cash Advance',
  description: 'Get a cash advance (GET /cashadvance/v4.1/cashadvances/{cashAdvanceId}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    cashAdvanceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Cash advance ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/cashadvance/v4.1/cashadvances/${safeUrlPathSegment(params.cashAdvanceId, 'cashAdvanceId')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Cash advance detail payload',
      properties: {
        cashAdvanceId: {
          type: 'string',
          description: 'Unique identifier of the cash advance',
          optional: true,
        },
        name: { type: 'string', description: 'Cash advance name', optional: true },
        purpose: {
          type: 'string',
          description: 'Purpose for the cash advance',
          optional: true,
        },
        comment: {
          type: 'string',
          description: 'Comment recorded on the cash advance',
          optional: true,
        },
        accountCode: {
          type: 'string',
          description: 'Account code linked to the employee',
          optional: true,
        },
        requestDate: {
          type: 'string',
          description: 'Datetime the cash advance was requested (UTC, YYYY-MM-DD hh:mm:ss)',
          optional: true,
        },
        issuedDate: {
          type: 'string',
          description:
            'Datetime the cash advance was issued (UTC, YYYY-MM-DD hh:mm:ss); null until issued',
          optional: true,
          nullable: true,
        },
        lastModifiedDate: {
          type: 'string',
          description: 'Datetime the cash advance was last modified (UTC, YYYY-MM-DD hh:mm:ss)',
          optional: true,
        },
        hasReceipts: {
          type: 'boolean',
          description: 'Whether the cash advance has receipts',
          optional: true,
        },
        reimbursementCurrency: {
          type: 'string',
          description: 'Reimbursement currency (3-letter ISO 4217 currency code)',
          optional: true,
        },
        amountRequested: {
          type: 'json',
          description: 'Amount requested for the cash advance',
          optional: true,
          properties: {
            amount: { type: 'string', description: 'Requested amount value', optional: true },
            currency: {
              type: 'string',
              description: '3-letter ISO 4217 currency code',
              optional: true,
            },
          },
        },
        availableBalance: {
          type: 'json',
          description: 'Unsubmitted balance for the cash advance',
          optional: true,
          properties: {
            amount: { type: 'string', description: 'Balance amount', optional: true },
            currency: {
              type: 'string',
              description: '3-letter ISO 4217 currency code',
              optional: true,
            },
          },
        },
        exchangeRate: {
          type: 'json',
          description: 'Exchange rate that applies to the cash advance',
          optional: true,
          properties: {
            value: { type: 'string', description: 'Exchange rate value', optional: true },
            operation: {
              type: 'string',
              description: 'Exchange rate operation (MULTIPLY)',
              optional: true,
            },
          },
        },
        approvalStatus: {
          type: 'json',
          description: 'Approval status of the cash advance',
          optional: true,
          properties: {
            code: {
              type: 'string',
              description:
                'Status code (C_PEND, C_APPR, C_COMP, C_FILE, C_ISSU, C_NISU, C_NOTF, C_PECA, or C_REJE)',
              optional: true,
            },
            name: { type: 'string', description: 'Status display name', optional: true },
          },
        },
        paymentType: {
          type: 'json',
          description: 'Payment type for the cash advance',
          optional: true,
          properties: {
            paymentCode: { type: 'string', description: 'Payment type code', optional: true },
            description: {
              type: 'string',
              description: 'Payment method description',
              optional: true,
            },
          },
        },
      },
    },
  },
}
