import type { ListBudgetsParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listBudgetsTool: InternalToolConfig<ListBudgetsParams, SapConcurResponse> = {
  id: 'sap_concur_list_budgets',
  name: 'SAP Concur List Budgets',
  description: 'List budget item headers (GET /budget/v4/budgetItemHeader).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    adminView: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When true, returns all budgets for the entity; when false (default), only budgets owned by the current user',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Zero-based row offset of the page (default 0). Concur returns up to 50 budget headers per page',
    },
    responseSchema: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Response schema variant: "COMPACT" omits managers, approvers, viewers, team members, and fiscal periods. Defaults to the non-compact schema',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/budget/v4/budgetItemHeader`,
      method: 'GET',
      query: buildListQuery({
        adminView: params.adminView,
        offset: params.offset,
        responseSchema: params.responseSchema,
      }),
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'Budget headers collection payload',
      properties: {
        budgetItemHeaders: {
          type: 'array',
          optional: true,
          description:
            'Budget item headers on this page. Budget item details (per-period amounts) are not returned here; use Get Budget for them',
          items: {
            type: 'json',
            properties: {
              id: { type: 'string', optional: true, description: 'Budget item header ID' },
              name: { type: 'string', optional: true, description: 'Admin-facing budget name' },
              description: {
                type: 'string',
                optional: true,
                description: 'User-friendly budget name shown to end users',
              },
              budgetItemStatusType: {
                type: 'string',
                optional: true,
                description: 'Status: OPEN, CLOSED, or REMOVED',
              },
              budgetType: {
                type: 'string',
                optional: true,
                description: 'Type: PERSONAL_USE, BUDGET, RESTRICTED, or TEAM',
              },
              periodType: {
                type: 'string',
                optional: true,
                description:
                  'Fiscal period type used by the budget details (e.g. YEARLY, QUARTERLY)',
              },
              currencyCode: {
                type: 'string',
                optional: true,
                description: 'ISO 4217 budget currency code',
              },
              annualBudget: {
                type: 'number',
                optional: true,
                description: 'Total budget amount for the fiscal year',
              },
              isTest: { type: 'boolean', optional: true, description: 'Test budget flag' },
              active: {
                type: 'boolean',
                optional: true,
                description: 'Whether the budget is displayed on user screens',
              },
              owned: {
                type: 'boolean',
                optional: true,
                description: 'Whether the caller owns this budget',
              },
              createdDate: {
                type: 'string',
                optional: true,
                description: 'UTC creation timestamp',
              },
              lastModifiedDate: {
                type: 'string',
                optional: true,
                description: 'UTC last-modified timestamp',
              },
              budgetAmounts: {
                type: 'json',
                optional: true,
                description:
                  'Accumulated amounts (pendingAmount, spendAmount, unExpensedAmount, availableAmount, adjustedBudgetAmount, consumedPercent, threshold)',
              },
              fiscalYear: {
                type: 'json',
                optional: true,
                description: 'Fiscal year (id, name, displayName, startDate, endDate, status)',
              },
              owner: {
                type: 'json',
                optional: true,
                description:
                  'Budget owner (id, externalUserCUUID, employeeUuid, name, email, employeeId)',
              },
              budgetCategory: {
                type: 'json',
                optional: true,
                description: 'Budget category (id, name, description, statusType), or null',
              },
              costObjects: {
                type: 'array',
                optional: true,
                description:
                  'Tracking field matches (fieldDefinitionId, code, value, listKey, operator, displayName)',
                items: { type: 'json' },
              },
              budgetManagers: {
                type: 'array',
                optional: true,
                description:
                  'Budget managers (id, externalUserCUUID, employeeUuid, name, email, employeeId); omitted in COMPACT mode',
                items: { type: 'json' },
              },
              budgetApprovers: {
                type: 'array',
                optional: true,
                description:
                  'Budget approvers (id, externalUserCUUID, employeeUuid, name, email, employeeId); omitted in COMPACT mode',
                items: { type: 'json' },
              },
              budgetViewers: {
                type: 'array',
                optional: true,
                description:
                  'Budget viewers (id, externalUserCUUID, employeeUuid, name, email, employeeId); omitted in COMPACT mode',
                items: { type: 'json' },
              },
              budgetTeamMembers: {
                type: 'array',
                optional: true,
                description:
                  'Team member entries (budgetPerson, startDate, endDate, active, status); omitted in COMPACT mode',
                items: { type: 'json' },
              },
              dateRange: {
                type: 'json',
                optional: true,
                description: 'Custom date range of the budget, or null',
              },
              budgetItemHeaderId: {
                type: 'string',
                optional: true,
                description: 'Budget item header ID (same as id)',
              },
              budgetName: { type: 'string', optional: true, description: 'Budget name' },
            },
          },
        },
        totalRows: {
          type: 'number',
          optional: true,
          description: 'Total number of budget headers',
        },
        offset: { type: 'number', optional: true, description: 'Offset of the current page' },
        limit: {
          type: 'number',
          optional: true,
          description: 'Page size (Concur returns up to 50)',
        },
        href: { type: 'string', optional: true, description: 'URL of the current page' },
        previous: {
          type: 'json',
          optional: true,
          description: 'Previous page link ({ href }); null on the first page',
          properties: {
            href: { type: 'string', optional: true, description: 'Previous page URL' },
          },
        },
        next: {
          type: 'json',
          optional: true,
          description:
            'Next page link ({ href }); null when no results remain. This is the only forward cursor for paging',
          properties: {
            href: { type: 'string', optional: true, description: 'Next page URL' },
          },
        },
      },
    },
  },
}
