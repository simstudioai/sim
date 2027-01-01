import { expectedExpenseOutputProperties } from '@/tools/sap_concur/outputs'
import type { CreateExpectedExpenseParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const createExpectedExpenseTool: InternalToolConfig<
  CreateExpectedExpenseParams,
  SapConcurResponse
> = {
  id: 'sap_concur_create_expected_expense',
  name: 'SAP Concur Create Expected Expense',
  description:
    'Create an expected expense on a travel request (POST /travelrequest/v4/requests/{requestUuid}/expenses).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    requestUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Travel request UUID',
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
        'Expected expense payload (Expected Expense schema). Required: expenseType ({ id }), transactionAmount ({ value, currency }), and transactionDate. Optional: businessPurpose, location ({ city, countryCode } or { iataCode }), exchangeRate, allocations, custom fields, and tripData ({ segmentType: { category, code }, tripType, agencyBooked, legs: [{ startDate, startTime, startLocation, endLocation, returnLeg, class }] }) for travel segments.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/expenses`,
      method: 'POST',
      body: params.body,
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Created expected expense',
      properties: expectedExpenseOutputProperties,
    },
  },
}
