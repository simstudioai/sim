import type { ListFiscalYearsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig, OutputProperty } from '@/tools/types'

const fiscalPeriodItem: NonNullable<OutputProperty['items']> = {
  type: 'json',
  properties: {
    id: { type: 'string', description: 'Fiscal period ID', optional: true },
    name: { type: 'string', description: 'Fiscal period name', optional: true },
    fiscalPeriodStatus: {
      type: 'string',
      description: 'Status: OPEN, CLOSED, or REMOVED',
      optional: true,
    },
    periodType: {
      type: 'string',
      description: 'Period type: MONTHLY, QUARTERLY, YEARLY, or CUSTOM',
      optional: true,
    },
    startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)', optional: true },
    endDate: { type: 'string', description: 'End date (YYYY-MM-DD)', optional: true },
    spendDate: {
      type: 'string',
      description: 'Current date once the period has started, otherwise null',
      optional: true,
      nullable: true,
    },
    currentPeriod: {
      type: 'boolean',
      description: 'Whether this is the current fiscal period',
      optional: true,
    },
  },
}

export const listFiscalYearsTool: InternalToolConfig<ListFiscalYearsParams, SapConcurResponse> = {
  id: 'sap_concur_list_fiscal_years',
  name: 'SAP Concur List Fiscal Years',
  description:
    'List the fiscal years and their fiscal periods used for budgets and reporting (GET /budget/v4/fiscalYear).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    lastModifiedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only return fiscal years changed after this UTC date and time (YYYY-MM-DDTHH:MM:SS, e.g. 2016-03-29T16:12:20)',
    },
    includeRemoved: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return removed fiscal years (default false)',
    },
    sorted: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort the fiscal periods of each fiscal year by start date (default false)',
    },
  },
  operation: {
    input: (params) => {
      const query = buildListQuery({
        lastModifiedAfter: params.lastModifiedAfter,
        includeRemoved: params.includeRemoved,
        sorted: params.sorted,
      })
      return {
        ...baseSapConcurInput(params),
        path: '/budget/v4/fiscalYear',
        method: 'GET',
        ...(Object.keys(query).length > 0 ? { query } : {}),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'array',
      description: 'Top-level array of fiscal years. Date range fiscal periods are not returned',
      items: {
        type: 'json',
        properties: {
          id: { type: 'string', description: 'Fiscal year ID', optional: true },
          name: { type: 'string', description: 'Fiscal year name', optional: true },
          displayName: { type: 'string', description: 'Display name', optional: true },
          status: {
            type: 'string',
            description: 'Status: OPEN, CLOSED, or REMOVED',
            optional: true,
          },
          startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)', optional: true },
          endDate: { type: 'string', description: 'End date (YYYY-MM-DD)', optional: true },
          currentYear: {
            type: 'boolean',
            description: 'Whether this is the current fiscal year',
            optional: true,
          },
          lastModified: {
            type: 'string',
            description: 'UTC date and time the fiscal year last changed',
            optional: true,
          },
          monthlyFiscalPeriods: {
            type: 'array',
            description: 'Monthly fiscal periods',
            optional: true,
            items: fiscalPeriodItem,
          },
          quarterlyFiscalPeriods: {
            type: 'array',
            description: 'Quarterly fiscal periods',
            optional: true,
            items: fiscalPeriodItem,
          },
          yearlyFiscalPeriods: {
            type: 'array',
            description: 'Yearly fiscal periods',
            optional: true,
            items: fiscalPeriodItem,
          },
          customFiscalPeriods: {
            type: 'array',
            description: 'Custom (API-only) fiscal periods',
            optional: true,
            items: fiscalPeriodItem,
          },
        },
      },
    },
  },
}
