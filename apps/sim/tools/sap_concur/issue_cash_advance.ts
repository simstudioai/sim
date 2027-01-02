import type { IssueCashAdvanceParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const issueCashAdvanceTool: InternalToolConfig<IssueCashAdvanceParams, SapConcurResponse> = {
  id: 'sap_concur_issue_cash_advance',
  name: 'SAP Concur Issue Cash Advance',
  description: 'Issue a cash advance (POST /cashadvance/v4.1/cashadvances/{cashAdvanceId}/issue).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    cashAdvanceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Cash advance ID to issue',
    },
    body: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Optional request body. All fields are optional: accountCode (string), comment (string, max 2000 characters), and exchangeRate (number; the system rate is used when omitted).',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/cashadvance/v4.1/cashadvances/${safeUrlPathSegment(params.cashAdvanceId, 'cashAdvanceId')}/issue`,
      method: 'POST',
      body: params.body ?? {},
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Issue cash advance result payload',
      properties: {
        issuedDate: {
          type: 'string',
          description: 'Datetime the cash advance was issued (UTC; the example shows YYYY-MM-DD)',
          optional: true,
        },
        status: {
          type: 'json',
          description: 'Cash advance status after the issue action',
          optional: true,
          properties: {
            code: { type: 'string', description: 'Status code', optional: true },
            name: { type: 'string', description: 'Status display name', optional: true },
          },
        },
      },
    },
  },
}
