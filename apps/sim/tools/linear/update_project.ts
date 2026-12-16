import type { LinearUpdateProjectParams, LinearUpdateProjectResponse } from '@/tools/linear/types'
import { PROJECT_FULL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateProjectTool: ToolConfig<
  LinearUpdateProjectParams,
  LinearUpdateProjectResponse
> = {
  id: 'linear_update_project',
  name: 'Linear Update Project',
  description: 'Update an existing project in Linear',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Project ID to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New project name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New project description',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Deprecated: Linear no longer accepts a project state on update. Use statusId instead; a state given without statusId fails with an error.',
    },
    statusId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project status ID to move the project to (see List Project Statuses). Omit to keep the current status.',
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
      description: 'Project start date (ISO format: YYYY-MM-DD)',
    },
    targetDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project target date (ISO format: YYYY-MM-DD)',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New project overview in Markdown. Replaces the current overview',
    },
    memberIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of user IDs to set as project members (replaces the current list)',
    },
    projectLabelIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of project label IDs to set on the project (replaces the current list)',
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
      const input: Record<string, any> = {}

      if (params.name != null && params.name !== '') {
        input.name = params.name
      }
      if (params.description != null && params.description !== '') {
        input.description = params.description
      }
      if (params.statusId != null && params.statusId !== '') {
        input.statusId = params.statusId
      } else if (params.state != null && params.state !== '') {
        throw new Error(
          'Linear no longer accepts a project state. Set a project status ID (statusId) instead; List Project Statuses returns the available IDs.'
        )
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
          mutation UpdateProject($id: String!, $input: ProjectUpdateInput!) {
            projectUpdate(id: $id, input: $input) {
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
          id: params.projectId,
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
        error: data.errors[0]?.message || 'Failed to update project',
        output: {},
      }
    }

    const result = data.data.projectUpdate
    if (!result.success) {
      return {
        success: false,
        error: 'Project update was not successful',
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
      description: 'The updated project',
      properties: PROJECT_FULL_OUTPUT_PROPERTIES,
    },
  },
}
