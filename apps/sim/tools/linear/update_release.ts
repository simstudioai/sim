import type {
  LinearRelease,
  LinearUpdateReleaseParams,
  LinearUpdateReleaseResponse,
} from '@/tools/linear/types'
import { RELEASE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedUpdateFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateReleaseTool: ToolConfig<
  LinearUpdateReleaseParams,
  LinearUpdateReleaseResponse
> = {
  id: 'linear_update_release',
  name: 'Linear Update Release',
  description: 'Update a Linear release or move it to another stage of its pipeline',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    releaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release ID to update',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New name',
    },
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New version label',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description',
    },
    commitSha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New commit SHA',
    },
    stageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Stage ID to move the release to',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New planned start date (YYYY-MM-DD)',
    },
    targetDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New planned completion date (YYYY-MM-DD)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UpdateRelease($id: String!, $input: ReleaseUpdateInput!) {
            releaseUpdate(id: $id, input: $input) {
              success
              release {
                id
                name
                version
                description
                url
                commitSha
                startDate
                targetDate
                startedAt
                completedAt
                createdAt
                updatedAt
                archivedAt
                stage { id name type }
                pipeline { id name }
              }
            }
          }
        `,
      variables: {
        id: params.releaseId.trim(),
        input: definedUpdateFields({
          name: params.name,
          version: params.version,
          description: params.description,
          commitSha: params.commitSha,
          stageId: params.stageId,
          startDate: params.startDate,
          targetDate: params.targetDate,
        }),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ release: LinearRelease }>(
      response,
      'releaseUpdate',
      'Release update was not successful'
    )
    return { success: true, output: { release: result.release } }
  },

  outputs: {
    release: {
      type: 'object',
      description: 'The updated release',
      properties: RELEASE_OUTPUT_PROPERTIES,
    },
  },
}
