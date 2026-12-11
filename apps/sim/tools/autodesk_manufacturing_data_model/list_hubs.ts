import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  obj,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgListHubsParams,
  MfgListHubsResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const HUBS_QUERY = `query GetHubs($pagination: PaginationInput) {
  hubs(pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name hubDataVersion alternativeIdentifiers { dataManagementAPIHubId } }
  }
}`

const HUBS_ACROSS_REGIONS_QUERY = `query GetHubsAcrossRegions($pagination: PaginationInput) {
  hubBasicInfoAcrossRegions(pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name region }
  }
}`

export const autodeskManufacturingDataModelListHubsTool: ToolConfig<
  MfgListHubsParams,
  MfgListHubsResponse
> = {
  id: 'autodesk_manufacturing_data_model_list_hubs',
  name: 'Autodesk Manufacturing Data Model List Hubs',
  description:
    "List the Fusion hubs the signed-in user can reach: in the request's region, or in every region with each hub's region.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    allRegions: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "List hubs in every region with each hub's region (hubBasicInfoAcrossRegions) instead of only the request's region",
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Hubs per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => ({
      query: params.allRegions ? HUBS_ACROSS_REGIONS_QUERY : HUBS_QUERY,
      variables: {
        pagination: paginationInput(params.cursor, pageLimit(params.limit, 'limit')),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const { data } = await readMfgGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      params?.allRegions ? data.hubBasicInfoAcrossRegions : data.hubs
    )
    return {
      success: true,
      output: {
        hubs: results.map((hub) => ({
          id: toStringOrNull(hub.id),
          name: toStringOrNull(hub.name),
          region: toStringOrNull(hub.region),
          hubDataVersion: toStringOrNull(hub.hubDataVersion),
          dataManagementHubId: toStringOrNull(
            obj(hub, 'alternativeIdentifiers')?.dataManagementAPIHubId
          ),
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
          id: { type: 'string', description: 'Hub ID (urn:adsk.ace:prod.scope:...)' },
          name: { type: 'string', description: 'Hub name', nullable: true },
          region: {
            type: 'string',
            description: 'Region the hub lives in (All Regions only)',
            nullable: true,
          },
          hubDataVersion: {
            type: 'string',
            description: 'Hub data version; v3 needs 2.0.0 (single-region listing only)',
            nullable: true,
          },
          dataManagementHubId: {
            type: 'string',
            description: 'The same hub in the Data Management API (single-region listing only)',
            nullable: true,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
