import type { LinearArchiveProjectParams, LinearArchiveProjectResponse } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearArchiveProjectTool: ToolConfig<
  LinearArchiveProjectParams,
  LinearArchiveProjectResponse
> = {
  id: 'linear_archive_project',
  name: 'Linear Archive Project',
  description:
    'Archive a project in Linear. Linear moves the project to the trash, the same as Delete Project',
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
      description: 'Project ID to archive',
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
        mutation ArchiveProject($id: String!) {
          projectDelete(id: $id) {
            success
            entity {
              id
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
        error: data.errors[0]?.message || 'Failed to archive project',
        output: {},
      }
    }

    const result = data.data.projectDelete
    if (!result.success) {
      return {
        success: false,
        error: 'Project archive was not successful',
        output: {},
      }
    }

    return {
      success: true,
      output: {
        success: result.success,
        projectId: result.entity?.id || '',
      },
    }
  },

  outputs: {
    success: {
      type: 'boolean',
      description: 'Whether the archive operation was successful',
    },
    projectId: {
      type: 'string',
      description: 'The ID of the archived project',
    },
  },
}
