import type { LinearListCustomersParams, LinearListCustomersResponse } from '@/tools/linear/types'
import { CUSTOMER_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { containsText, linearAuthorizationHeader, linearFilter } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListCustomersTool: ToolConfig<
  LinearListCustomersParams,
  LinearListCustomersResponse
> = {
  id: 'linear_list_customers',
  name: 'Linear List Customers',
  description: 'List all customers in Linear',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of customers to return (default: 50)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for pagination',
    },
    includeArchived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include archived customers (default: false)',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only customers whose name contains this text (case-insensitive)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Missing access token for Linear API request')
      }
      return {
        'Content-Type': 'application/json',
        Authorization: linearAuthorizationHeader(params.accessToken),
      }
    },
    body: (params) => ({
      query: `
        query ListCustomers($filter: CustomerFilter, $first: Int, $after: String, $includeArchived: Boolean) {
          customers(filter: $filter, first: $first, after: $after, includeArchived: $includeArchived) {
            nodes {
              id
              name
              domains
              externalIds
              logoUrl
              slugId
              approximateNeedCount
              revenue
              size
              createdAt
              updatedAt
              archivedAt
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
      variables: {
        filter: linearFilter({ name: containsText(params.nameFilter) }),
        first: params.first ? Number(params.first) : 50,
        after: params.after?.trim() || undefined,
        includeArchived: params.includeArchived || false,
      },
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to list customers',
        output: {},
      }
    }

    const result = data.data.customers
    return {
      success: true,
      output: {
        customers: result.nodes,
        pageInfo: {
          hasNextPage: result.pageInfo.hasNextPage,
          endCursor: result.pageInfo.endCursor,
        },
      },
    }
  },

  outputs: {
    customers: {
      type: 'array',
      description: 'Array of customers',
      items: {
        type: 'object',
        properties: CUSTOMER_OUTPUT_PROPERTIES,
      },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
