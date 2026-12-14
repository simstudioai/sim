import type { LinearCreateProjectParams, LinearCreateProjectResponse } from '@/tools/linear/types'
import { PROJECT_FULL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateProjectTool: ToolConfig<
  LinearCreateProjectParams,
  LinearCreateProjectResponse
> = {
  id: 'linear_create_project',
  name: 'Linear Create Project',
  description: 'Create a new project in Linear',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    teamId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Team ID to create the project in',
    },
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project description',
    },
    leadId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the project lead',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project start date (YYYY-MM-DD)',
    },
    targetDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project target date (YYYY-MM-DD)',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project priority (0-4)',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full project overview in Markdown',
    },
    memberIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of user IDs to set as project members',
    },
    projectLabelIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of project label IDs to set on the project',
    },
    statusId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project status ID to start the project in',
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
      const input: Record<string, any> = {
        teamIds: [params.teamId],
        name: params.name,
      }

      if (params.description != null && params.description !== '') {
        input.description = params.description
      }
      if (params.statusId) {
        input.statusId = params.statusId
      }
      if (params.content != null && params.content !== '') {
        input.content = params.content
      }
      if (Array.isArray(params.memberIds)) {
        input.memberIds = params.memberIds
      }
      if (Array.isArray(params.projectLabelIds)) {
        input.labelIds = params.projectLabelIds
      }
      if (params.leadId != null && params.leadId !== '') {
        input.leadId = params.leadId
      }
      if (params.startDate != null && params.startDate !== '') {
        input.startDate = params.startDate
      }
      if (params.targetDate != null && params.targetDate !== '') {
        input.targetDate = params.targetDate
      }
      if (params.priority != null) {
        input.priority = Number(params.priority)
      }

      return {
        query: `
          mutation CreateProject($input: ProjectCreateInput!) {
            projectCreate(input: $input) {
              success
              project {
                id
                name
                description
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
          }
        `,
        variables: {
          input,
        },
      }
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to create project',
        output: {},
      }
    }

    const result = data.data.projectCreate
    if (!result.success) {
      return {
        success: false,
        error: 'Project creation was not successful',
        output: {},
      }
    }

    const project = result.project
    return {
      success: true,
      output: {
        project: {
          id: project.id,
          name: project.name,
          description: project.description,
          state: project.state,
          status: project.status,
          priority: project.priority,
          health: project.health,
          progress: project.progress,
          startDate: project.startDate,
          targetDate: project.targetDate,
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
      description: 'The created project',
      properties: PROJECT_FULL_OUTPUT_PROPERTIES,
    },
  },
}
