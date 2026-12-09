import type {
  LinearConnection,
  LinearListReleasesParams,
  LinearListReleasesResponse,
  LinearRelease,
} from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, RELEASE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import {
  containsText,
  linearFilter,
  linearHeaders,
  linearPage,
  matchesId,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListReleasesTool: ToolConfig<
  LinearListReleasesParams,
  LinearListReleasesResponse
> = {
  id: 'linear_list_releases',
  name: 'Linear List Releases',
  description: 'List Linear releases, optionally filtered by pipeline, stage type, or name',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    pipelineId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only releases in this release pipeline ID',
    },
    stageType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only releases in a stage of this type: planned, started, completed, or canceled',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only releases whose name contains this text (case-insensitive)',
    },
    includeArchived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include archived releases',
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
          query ListReleases($filter: ReleaseFilter, $first: Int, $after: String, $includeArchived: Boolean) {
            releases(filter: $filter, first: $first, after: $after, includeArchived: $includeArchived) {
              nodes {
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
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: {
        filter: linearFilter({
          pipeline: matchesId(params.pipelineId),
          stage: params.stageType ? { type: { eq: params.stageType } } : undefined,
          name: containsText(params.nameFilter),
        }),
        includeArchived: params.includeArchived || false,
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearRelease>>(
      response,
      'releases',
      'Failed to list releases'
    )
    return { success: true, output: { releases: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    releases: {
      type: 'array',
      description: 'Releases',
      items: { type: 'object', properties: RELEASE_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
