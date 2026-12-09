import type {
  LinearConnection,
  LinearInitiativeLink,
  LinearListProjectInitiativesParams,
  LinearListProjectInitiativesResponse,
} from '@/tools/linear/types'
import { INITIATIVE_LINK_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListProjectInitiativesTool: ToolConfig<
  LinearListProjectInitiativesParams,
  LinearListProjectInitiativesResponse
> = {
  id: 'linear_list_project_initiatives',
  name: 'Linear List Project Initiatives',
  description:
    'List the initiatives a Linear project belongs to, with the link ID that removes it from each one',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID',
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
          query ListProjectInitiatives($id: String!, $first: Int, $after: String) {
            project(id: $id) {
              initiativeToProjects(first: $first, after: $after) {
                nodes {
                  id
                  initiative { id name status }
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        `,
      variables: { id: params.projectId.trim(), ...linearPage(params) },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{
      initiativeToProjects: LinearConnection<LinearInitiativeLink>
    }>(response, 'project', 'Project not found')
    return {
      success: true,
      output: {
        initiativeLinks: result.initiativeToProjects.nodes,
        pageInfo: result.initiativeToProjects.pageInfo,
      },
    }
  },

  outputs: {
    initiativeLinks: {
      type: 'array',
      description: 'Links between the project and its initiatives',
      items: { type: 'object', properties: INITIATIVE_LINK_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
