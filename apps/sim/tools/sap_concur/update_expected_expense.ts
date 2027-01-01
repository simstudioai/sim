import { expectedExpenseOutputProperties } from '@/tools/sap_concur/outputs'
import type { SapConcurResponse, UpdateExpectedExpenseParams } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateExpectedExpenseTool: InternalToolConfig<
  UpdateExpectedExpenseParams,
  SapConcurResponse
> = {
  id: 'sap_concur_update_expected_expense',
  name: 'SAP Concur Update Expected Expense',
  description: 'Update an expected expense (PUT /travelrequest/v4/expenses/{expenseUuid}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    expenseUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expected expense UUID to update',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
    body: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Expected expense payload (Expected Expense schema), e.g. expenseType ({ id }), transactionAmount ({ value, currency }), transactionDate, businessPurpose, location, allocations, or tripData.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/expenses/${safeUrlPathSegment(params.expenseUuid, 'expenseUuid')}`,
      method: 'PUT',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Updated expected expense',
      properties: expectedExpenseOutputProperties,
    },
  },
}
