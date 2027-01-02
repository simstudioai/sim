import type { ListBudgetCategoriesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listBudgetCategoriesTool: InternalToolConfig<
  ListBudgetCategoriesParams,
  SapConcurResponse
> = {
  id: 'sap_concur_list_budget_categories',
  name: 'SAP Concur List Budget Categories',
  description: 'List budget categories (GET /budget/v4/budgetCategory).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/budget/v4/budgetCategory`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Top-level array of budget category objects',
      items: {
        type: 'json',
        properties: {
          id: { type: 'string', optional: true, description: 'Category ID' },
          name: { type: 'string', optional: true, description: 'Admin-facing category name' },
          description: { type: 'string', optional: true, description: 'Friendly name' },
          statusType: {
            type: 'string',
            optional: true,
            description: 'Status: OPEN or REMOVED',
          },
          expenseTypes: {
            type: 'array',
            optional: true,
            description:
              'Expense types in this category (id, featureTypeCode, expenseTypeCode, name)',
            items: { type: 'json' },
          },
        },
      },
    },
  },
}
