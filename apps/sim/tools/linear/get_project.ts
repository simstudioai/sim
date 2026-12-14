import type { LinearGetProjectParams, LinearGetProjectResponse } from '@/tools/linear/types'
import { PROJECT_OVERVIEW_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetProjectTool: ToolConfig<LinearGetProjectParams, LinearGetProjectResponse> = {
  id: 'linear_get_project',
  name: 'Linear Get Project',
  description: 'Get a single project by ID from Linear',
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
      description: 'Linear project ID',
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
        query GetProject($id: String!) {
          project(id: $id) {
            id
            name
            description
            content
            state
            status {
              id
              name
              type
            }
            priority
            health
            progress
            startDate
            targetDate
            completedAt
            canceledAt
            archivedAt
            url
            lead {
              id
              name
              email
            }
            teams {
              nodes {
                id
                name
              }
            }
          }
        }
      `,
      variables: {
        id: params.projectId,
      },
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to fetch project',
        output: {},
      }
    }

    const project = data.data.project
    return {
      success: true,
      output: {
        project: {
          id: project.id,
          name: project.name,
          description: project.description,
          content: project.content,
          state: project.state,
          status: project.status,
          priority: project.priority,
          health: project.health,
          progress: project.progress,
          startDate: project.startDate,
          targetDate: project.targetDate,
          completedAt: project.completedAt,
          canceledAt: project.canceledAt,
          archivedAt: project.archivedAt,
          url: project.url,
          lead: project.lead,
          teams: project.teams?.nodes || [],
        },
      },
    }
  },

  outputs: {
    project: {
      type: 'object',
      description: 'The project with full details',
      properties: PROJECT_OVERVIEW_OUTPUT_PROPERTIES,
    },
  },
}
