import type {
  LinearGetReleaseParams,
  LinearGetReleaseResponse,
  LinearReleaseDetail,
} from '@/tools/linear/types'
import { RELEASE_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetReleaseTool: ToolConfig<LinearGetReleaseParams, LinearGetReleaseResponse> = {
  id: 'linear_get_release',
  name: 'Linear Get Release',
  description: 'Get a Linear release with up to 100 of its issues',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    releaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release ID (UUID) or slug ID',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query GetRelease($id: String!) {
            release(id: $id) {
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
              issueCount
              issues(first: 100) {
                nodes {
                  id
                  identifier
                  title
                  url
                  state { id name type }
                }
              }
            }
          }
        `,
      variables: { id: params.releaseId.trim() },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<
      Omit<LinearReleaseDetail, 'issues'> & { issues: { nodes: LinearReleaseDetail['issues'] } }
    >(response, 'release', 'Release not found')
    return { success: true, output: { release: { ...result, issues: result.issues.nodes } } }
  },

  outputs: {
    release: {
      type: 'object',
      description: 'The release',
      properties: RELEASE_DETAIL_OUTPUT_PROPERTIES,
    },
  },
}
