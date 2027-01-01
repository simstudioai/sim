import { travelRequestCommentOutputProperties } from '@/tools/sap_concur/outputs'
import type { ListExpectedExpenseCommentsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listExpectedExpenseCommentsTool: InternalToolConfig<
  ListExpectedExpenseCommentsParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_expected_expense_comments',
  name: 'SAP Concur List Expected Expense Comments',
  description:
    'List comments on an expected expense (GET /travelrequest/v4/expenses/{expenseUuid}/comments).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    expenseUuid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Expected expense UUID',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Concur user UUID performing the action. Required with a company token (the default client_credentials grant); omitting it returns 400 missingRequiredParam.',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/travelrequest/v4/expenses/${safeUrlPathSegment(params.expenseUuid, 'expenseUuid')}/comments`,
      method: 'GET',
      query: buildListQuery({ userId: params.userId?.trim() }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Comments on the expected expense',
      items: { type: 'json', properties: travelRequestCommentOutputProperties },
    },
  },
}
