import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type { AecListHubsParams, AecListHubsResponse } from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_PAGE_LIMITS,
  AEC_REGION_PARAM,
  aecHeaders,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetHubs($pagination: PaginationInput) {
  hubs(pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name }
  }
}`

export const autodeskAecDataModelListHubsTool: ToolConfig<AecListHubsParams, AecListHubsResponse> =
  {
    id: 'autodesk_aec_data_model_list_hubs',
    name: 'Autodesk AEC Data Model List Hubs',
    description:
      'List the ACC hubs the signed-in user can reach through the AEC Data Model, one page at a time.',
    version: '1.0.0',
    effect: 'read',
    oauth: AUTODESK_USER_OAUTH,

    params: {
      accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
      region: AEC_REGION_PARAM,
      cursor: CURSOR_PARAM,
      limit: limitParam(`Hubs per page (1-${AEC_PAGE_LIMITS.hubs}, default 100)`),
    },

    request: {
      url: AEC_DATA_MODEL_GRAPHQL_URL,
      method: 'POST',
      headers: aecHeaders,
      body: (params) => ({
        query: QUERY,
        variables: {
          pagination: paginationInput(
            params.cursor,
            pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.hubs)
          ),
        },
      }),
    },
    errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

    transformResponse: async (response) => {
      const { data } = await readAecGraphQl(response)
      const { results, nextCursor, pageSize } = graphQlList(data.hubs)
      return {
        success: true,
        output: {
          hubs: results.map((hub) => ({
            id: toStringOrNull(hub.id),
            name: toStringOrNull(hub.name),
          })),
          nextCursor,
          pageSize,
        },
      }
    },

    outputs: {
      hubs: {
        type: 'array',
        description: 'Hubs in this page',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Hub ID (b.<uuid>)' },
            name: { type: 'string', description: 'Hub name', nullable: true },
          },
        },
      },
      ...PAGINATION_OUTPUTS,
    },
  }
