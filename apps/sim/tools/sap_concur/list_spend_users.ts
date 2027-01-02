import type { ListSpendUsersParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  buildListQuery,
  SAP_CONCUR_AUTH_PARAMS,
  spendUserOutputProperties,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'

export const listSpendUsersTool: InternalToolConfig<ListSpendUsersParams, SapConcurResponse> = {
  id: 'sap_concur_list_spend_users',
  name: 'SAP Concur List Spend Users',
  description:
    'List the spend settings (reimbursement, ledger, approvers, roles, preferences) of users in the company (GET /profile/spend/v4.1/Users).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    startIndex: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1-based index of the first user to return',
    },
    count: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of users per page (1-100)',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'SCIM filter on spend fields, e.g. urn:ietf:params:scim:schemas:extension:spend:2.0:User:country eq "US". Supported fields (eq, ne): cashAdvanceAccountCode, country, ledgerCode, locale, nonEmployee, reimbursementCurrency, reimbursementType, stateProvince, testEmployee; customData supports a complex value filter',
    },
  },
  operation: {
    input: (params) => {
      const query = buildListQuery({
        startIndex: params.startIndex,
        count: params.count,
        filter: params.filter,
      })
      return {
        ...baseSapConcurInput(params),
        path: '/profile/spend/v4.1/Users',
        method: 'GET',
        ...(Object.keys(query).length > 0 ? { query } : {}),
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'SCIM ListResponse of spend users',
      properties: {
        schemas: {
          type: 'array',
          description: 'SCIM schemas the response conforms to',
          optional: true,
          items: { type: 'string' },
        },
        totalResults: {
          type: 'number',
          description: 'Total number of matching users',
          optional: true,
        },
        startIndex: {
          type: 'number',
          description: '1-based index of the first user on this page',
          optional: true,
        },
        itemsPerPage: {
          type: 'number',
          description: 'Number of users on this page',
          optional: true,
        },
        Resources: {
          type: 'array',
          description: 'Spend users',
          optional: true,
          items: { type: 'json', properties: spendUserOutputProperties },
        },
      },
    },
  },
}
