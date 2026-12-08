import type { LinearListLabelsParams, LinearListLabelsResponse } from '@/tools/linear/types'
import { LABEL_FULL_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { containsText, linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListLabelsTool: ToolConfig<LinearListLabelsParams, LinearListLabelsResponse> = {
  id: 'linear_list_labels',
  name: 'Linear List Labels',
  description: 'List all labels in Linear workspace or team',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by team ID',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of labels to return (default: 50)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for pagination',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only labels whose name contains this text (case-insensitive)',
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
    body: (params) => {
      const filter: Record<string, any> = {}
      if (params.teamId) {
        filter.team = { id: { eq: params.teamId } }
      }

      const name = containsText(params.nameFilter)
      if (name) filter.name = name

      return {
        query: `
          query ListLabels($filter: IssueLabelFilter, $first: Int, $after: String) {
            issueLabels(filter: $filter, first: $first, after: $after) {
              nodes {
                id
                name
                color
                description
                isGroup
                createdAt
                updatedAt
                archivedAt
                team {
                  id
                  name
                }
              }
              pageInfo {
                hasNextPage
                endCursor
              }
            }
          }
        `,
        variables: {
          filter: Object.keys(filter).length > 0 ? filter : undefined,
          first: params.first ? Number(params.first) : 50,
          after: params.after?.trim() || undefined,
        },
      }
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to list labels',
        output: {},
      }
    }

    const result = data.data.issueLabels
    return {
      success: true,
      output: {
        labels: result.nodes,
        pageInfo: {
          hasNextPage: result.pageInfo.hasNextPage,
          endCursor: result.pageInfo.endCursor,
        },
      },
    }
  },

  outputs: {
    labels: {
      type: 'array',
      description: 'Array of labels',
      items: {
        type: 'object',
        properties: LABEL_FULL_OUTPUT_PROPERTIES,
      },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
