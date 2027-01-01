import type { CreateExpenseReportParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const createExpenseReportTool: InternalToolConfig<
  CreateExpenseReportParams,
  SapConcurResponse
> = {
  id: 'sap_concur_create_expense_report',
  name: 'SAP Concur Create Expense Report',
  description:
    'Create an expense report (POST /expensereports/v4/users/{userId}/context/{contextType}/reports — supported contexts: TRAVELER, PROXY).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Concur user UUID who will own the report',
    },
    contextType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Access context: TRAVELER (creating own report) or PROXY (creating on behalf of another user)',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Report payload (NewReport). Fields: name, policyId, businessPurpose, comment, countryCode, countrySubDivisionCode, customData ([{ id, value }]), reportDate, startDate, endDate (dates as YYYY-MM-DD). Which fields are mandatory depends on the company report form.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/expensereports/v4/users/${safeUrlPathSegment(params.userId, 'userId')}/context/${safeUrlPathSegment(params.contextType, 'contextType')}/reports`,
      method: 'POST',
      body: params.body,
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created expense report (201 Created)',
      properties: {
        uri: {
          type: 'string',
          description: 'URI of the new report; its last path segment is the report ID',
        },
      },
    },
  },
}
