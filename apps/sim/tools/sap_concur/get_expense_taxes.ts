import type { GetExpenseTaxesParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getExpenseTaxesTool: InternalToolConfig<GetExpenseTaxesParams, SapConcurResponse> = {
  id: 'sap_concur_get_expense_taxes',
  name: 'SAP Concur Get Expense Taxes',
  description:
    'Get the tax details of an expense on a report (GET /expensereports/v4/reports/{reportId}/expenses/{expenseId}/taxes). Requires a company-level access token.',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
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
      path: `/expensereports/v4/reports/${safeUrlPathSegment(params.reportId, 'reportId')}/expenses/${safeUrlPathSegment(params.expenseId, 'expenseId')}/taxes`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Expense tax details',
      properties: {
        expenseTaxes: {
          type: 'array',
          description: 'Taxes on the expense, one per tax authority',
          items: {
            type: 'json',
            properties: {
              taxAuthorityId: {
                type: 'string',
                description: 'Tax authority ID; identifies the tax on the expense',
              },
              taxAuthorityName: {
                type: 'string',
                description: 'Tax authority name',
                optional: true,
              },
              taxLabel: { type: 'string', description: 'Localized tax label', optional: true },
              taxCode: { type: 'string', description: 'Tax code', optional: true },
              taxFormId: { type: 'string', description: 'Tax form ID', optional: true },
              taxRateTypeId: { type: 'string', description: 'Tax rate type ID', optional: true },
              taxRateTypeName: {
                type: 'string',
                description: 'Tax rate type name',
                optional: true,
              },
              taxReclaimConfigurationId: {
                type: 'string',
                description: 'Tax reclaim configuration ID',
                optional: true,
              },
              taxTransactionAmount: {
                type: 'number',
                description: 'Tax transaction amount',
                optional: true,
              },
              taxPostedAmount: { type: 'number', description: 'Tax posted amount', optional: true },
              reclaimCode: { type: 'string', description: 'Tax reclaim code', optional: true },
              reclaimTransactionAmount: {
                type: 'number',
                description: 'Tax reclaim transaction amount',
                optional: true,
              },
              taxReclaimPostedAmount: {
                type: 'number',
                description: 'Tax reclaim posted amount',
                optional: true,
              },
              customData: {
                type: 'array',
                description: 'Custom field values (id, value, isValid, listItemUrl)',
                optional: true,
                items: { type: 'json' },
              },
            },
          },
        },
      },
    },
  },
}
