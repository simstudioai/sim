import type { GetRequestCashAdvanceParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurSingleResourceResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getRequestCashAdvanceTool: InternalToolConfig<
  GetRequestCashAdvanceParams,
  SapConcurResponse
> = {
  id: 'sap_concur_get_request_cash_advance',
  name: 'SAP Concur Get Request Cash Advance',
  description:
    'Get a single cash advance assigned to a travel request (GET /travelrequest/v4/cashadvances/{cashAdvanceUuid}). This endpoint exists for feature parity only and will be deprecated in the future — SAP recommends relying on the list of cash advances link available in the Request payload response instead.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    cashAdvanceUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Cash advance UUID (the id from List Travel Request Cash Advances, or from the cashAdvances link of a travel request)',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/cashadvances/${safeUrlPathSegment(params.cashAdvanceUuid, 'cashAdvanceUuid')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurSingleResourceResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Cash advance detail',
      properties: {
        cashAdvanceId: {
          type: 'string',
          description: 'Unique cash advance identifier',
          optional: true,
        },
        amountRequested: {
          type: 'json',
          description: 'Requested amount',
          optional: true,
          properties: {
            amount: {
              type: 'number',
              description: 'Preferred amount field — use this over value',
              optional: true,
            },
            value: {
              type: 'number',
              description: 'Legacy amount value — will soon be deprecated in favor of amount',
              optional: true,
            },
            currency: { type: 'string', description: 'Currency code', optional: true },
          },
        },
        approvalStatus: {
          type: 'json',
          description: 'Approval status',
          optional: true,
          properties: {
            code: {
              type: 'string',
              description:
                'Status code (C_PEND, C_APPR, C_COMP, C_FILE, C_ISSU, C_NISU, C_NOTF, C_PECA, or C_REJE)',
              optional: true,
            },
            name: { type: 'string', description: 'Status name', optional: true },
          },
        },
        requestDate: {
          type: 'string',
          description: 'Request datetime (ISO 8601)',
          optional: true,
        },
        issueDate: {
          type: 'string',
          description: 'Date the cash advance was issued (ISO 8601)',
          optional: true,
        },
        comment: {
          type: 'string',
          description: 'Comment attached to the cash advance',
          optional: true,
        },
        exchangeRate: {
          type: 'json',
          description: 'Exchange rate',
          optional: true,
          properties: {
            value: { type: 'number', description: 'Rate value', optional: true },
            operation: { type: 'string', description: 'Multiply or divide', optional: true },
          },
        },
      },
    },
  },
}
