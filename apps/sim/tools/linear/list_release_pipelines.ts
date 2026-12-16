import type {
  LinearConnection,
  LinearListReleasePipelinesParams,
  LinearListReleasePipelinesResponse,
  LinearReleasePipeline,
} from '@/tools/linear/types'
import { PAGE_INFO_OUTPUT, RELEASE_PIPELINE_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListReleasePipelinesTool: ToolConfig<
  LinearListReleasePipelinesParams,
  LinearListReleasePipelinesResponse
> = {
  id: 'linear_list_release_pipelines',
  name: 'Linear List Release Pipelines',
  description: 'List Linear release pipelines with their stages',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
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
          query ListReleasePipelines($first: Int, $after: String) {
            releasePipelines(first: $first, after: $after) {
              nodes {
                id
                name
                slugId
                type
                isProduction
                url
                createdAt
                updatedAt
                stages(first: 20) {
                  nodes { id name type position }
                }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: linearPage(params),
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<
      LinearConnection<
        Omit<LinearReleasePipeline, 'stages'> & {
          stages: { nodes: LinearReleasePipeline['stages'] }
        }
      >
    >(response, 'releasePipelines', 'Failed to list release pipelines')
    return {
      success: true,
      output: {
        releasePipelines: result.nodes.map((pipeline) => ({
          ...pipeline,
          stages: pipeline.stages.nodes,
        })),
        pageInfo: result.pageInfo,
      },
    }
  },

  outputs: {
    releasePipelines: {
      type: 'array',
      description: 'Release pipelines',
      items: { type: 'object', properties: RELEASE_PIPELINE_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
