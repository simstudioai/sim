import type {
  LinearConnection,
  LinearProjectSummary,
  LinearSearchProjectsParams,
  LinearSearchProjectsResponse,
} from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, PROJECT_SUMMARY_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearSearchProjectsTool: ToolConfig<
  LinearSearchProjectsParams,
  LinearSearchProjectsResponse
> = {
  id: 'linear_search_projects',
  name: 'Linear Search Projects',
  description: 'Search Linear projects by text and meaning',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search text',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team ID to narrow the search to',
    },
    includeArchived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include archived projects',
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
          query SearchProjects($term: String!, $teamId: String, $first: Int, $after: String, $includeArchived: Boolean) {
            searchProjects(term: $term, teamId: $teamId, first: $first, after: $after, includeArchived: $includeArchived) {
              nodes {
                id
                name
                description
                status { id name type }
                priority
                health
                progress
                startDate
                targetDate
                url
                lead { id name }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: {
        term: params.query,
        teamId: params.teamId?.trim() || undefined,
        includeArchived: params.includeArchived || false,
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearProjectSummary>>(
      response,
      'searchProjects',
      'Failed to search projects'
    )
    return { success: true, output: { projects: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    projects: {
      type: 'array',
      description: 'Matching projects',
      items: { type: 'object', properties: PROJECT_SUMMARY_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
