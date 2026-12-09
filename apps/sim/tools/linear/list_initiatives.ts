import type {
  LinearConnection,
  LinearInitiative,
  LinearListInitiativesParams,
  LinearListInitiativesResponse,
} from '@/tools/linear/types'
import { INITIATIVE_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import {
  containsText,
  linearFilter,
  linearHeaders,
  linearPage,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListInitiativesTool: ToolConfig<
  LinearListInitiativesParams,
  LinearListInitiativesResponse
> = {
  id: 'linear_list_initiatives',
  name: 'Linear List Initiatives',
  description: 'List Linear initiatives, optionally filtered by status or name',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only initiatives with this status: Proposed, Planned, Active, Completed, or Canceled',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only initiatives whose name contains this text (case-insensitive)',
    },
    includeArchived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include archived initiatives',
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
          query ListInitiatives($filter: InitiativeFilter, $first: Int, $after: String, $includeArchived: Boolean) {
            initiatives(filter: $filter, first: $first, after: $after, includeArchived: $includeArchived) {
              nodes {
                id
                name
                description
                status
                health
                priority
                targetDate
                url
                createdAt
                updatedAt
                startedAt
                completedAt
                archivedAt
                owner { id name }
                leadTeam { id name }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: {
        filter: linearFilter({
          status: params.status ? { eq: params.status } : undefined,
          name: containsText(params.nameFilter),
        }),
        includeArchived: params.includeArchived || false,
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearInitiative>>(
      response,
      'initiatives',
      'Failed to list initiatives'
    )
    return { success: true, output: { initiatives: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    initiatives: {
      type: 'array',
      description: 'Initiatives',
      items: { type: 'object', properties: INITIATIVE_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
