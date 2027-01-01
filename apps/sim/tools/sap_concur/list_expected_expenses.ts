import { expectedExpenseOutputProperties } from '@/tools/sap_concur/outputs'
import type { ListExpectedExpensesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listExpectedExpensesTool: InternalToolConfig<
  ListExpectedExpensesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_expected_expenses',
  name: 'SAP Concur List Expected Expenses',
  description:
    'List expected expenses on a travel request (GET /travelrequest/v4/requests/{requestUuid}/expenses).',
  version: '1.0.0',
  effect: 'read',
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
        'Concur user UUID performing the action. When omitted with a company token, the default system user is used.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/requests/${safeUrlPathSegment(params.requestUuid, 'requestUuid')}/expenses`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Expected expenses attached to the travel request',
      items: { type: 'json', properties: expectedExpenseOutputProperties },
    },
  },
}
