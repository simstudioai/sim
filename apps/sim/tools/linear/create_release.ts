import type {
  LinearCreateReleaseParams,
  LinearCreateReleaseResponse,
  LinearRelease,
} from '@/tools/linear/types'
import { RELEASE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateReleaseTool: ToolConfig<
  LinearCreateReleaseParams,
  LinearCreateReleaseResponse
> = {
  id: 'linear_create_release',
  name: 'Linear Create Release',
  description: 'Create a release in a Linear release pipeline',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    pipelineId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release pipeline ID or slug',
    },
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release name',
    },
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Version label, unique in the pipeline (e.g., v1.2.3)',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Release description',
    },
    commitSha: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Commit SHA of the release',
    },
    stageId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pipeline stage ID (default: set by the pipeline type)',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Planned start date (YYYY-MM-DD)',
    },
    targetDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Planned completion date (YYYY-MM-DD)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation CreateRelease($input: ReleaseCreateInput!) {
            releaseCreate(input: $input) {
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
        input: definedFields({
          pipelineId: params.pipelineId.trim(),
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
      'releaseCreate',
      'Release creation was not successful'
    )
    return { success: true, output: { release: result.release } }
  },

  outputs: {
    release: {
      type: 'object',
      description: 'The created release',
      properties: RELEASE_OUTPUT_PROPERTIES,
    },
  },
}
