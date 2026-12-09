import type {
  LinearConnection,
  LinearCustomView,
  LinearListCustomViewsParams,
  LinearListCustomViewsResponse,
} from '@/tools/linear/types'
import { CUSTOM_VIEW_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import {
  containsText,
  linearFilter,
  linearHeaders,
  linearPage,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListCustomViewsTool: ToolConfig<
  LinearListCustomViewsParams,
  LinearListCustomViewsResponse
> = {
  id: 'linear_list_custom_views',
  name: 'Linear List Custom Views',
  description: 'List the Linear custom views the connected user can open',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only views whose name contains this text (case-insensitive)',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 50, max: 250)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for the next page',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query ListCustomViews($filter: CustomViewFilter, $first: Int, $after: String) {
            customViews(filter: $filter, first: $first, after: $after) {
              nodes {
                id
                name
                description
                modelName
                shared
                slugId
                createdAt
                updatedAt
                owner { id name }
                team { id name }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: {
        filter: linearFilter({ name: containsText(params.nameFilter) }),
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearCustomView>>(
      response,
      'customViews',
      'Failed to list custom views'
    )
    return { success: true, output: { customViews: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    customViews: {
      type: 'array',
      description: 'Custom views',
      items: { type: 'object', properties: CUSTOM_VIEW_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
