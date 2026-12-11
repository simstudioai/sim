import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  obj,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  AecListProjectsParams,
  AecListProjectsResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_PAGE_LIMITS,
  AEC_REGION_PARAM,
  aecHeaders,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetProjects($hubId: ID!, $pagination: PaginationInput) {
  projects(hubId: $hubId, pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name alternativeIdentifiers { dataManagementAPIProjectId } }
  }
}`

export const autodeskAecDataModelListProjectsTool: ToolConfig<
  AecListProjectsParams,
  AecListProjectsResponse
> = {
  id: 'autodesk_aec_data_model_list_projects',
  name: 'Autodesk AEC Data Model List Projects',
  description: 'List the projects in an ACC hub through the AEC Data Model, one page at a time.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AEC_REGION_PARAM,
    hubId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hub ID from List Hubs (e.g. b.1a2b3c4d-...)',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam(`Projects per page (1-${AEC_PAGE_LIMITS.projects}, default 100)`),
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: (params) => ({
      query: QUERY,
      variables: {
        hubId: requiredId(params.hubId, 'Hub ID'),
        pagination: paginationInput(
          params.cursor,
          pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.projects)
        ),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(data, 'projects', 'Hub not found')
    )
    return {
      success: true,
      output: {
        projects: results.map((project) => ({
          id: toStringOrNull(project.id),
          name: toStringOrNull(project.name),
          dataManagementProjectId: toStringOrNull(
            obj(project, 'alternativeIdentifiers')?.dataManagementAPIProjectId
          ),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    projects: {
      type: 'array',
      description: 'Projects in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'AEC Data Model project ID' },
          name: { type: 'string', description: 'Project name', nullable: true },
          dataManagementProjectId: {
            type: 'string',
            description: 'The same project in the Data Management API (b.<uuid>)',
            nullable: true,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
