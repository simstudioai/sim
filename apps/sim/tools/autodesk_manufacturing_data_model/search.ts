import { isRecordLike } from '@sim/utils/object'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
  obj,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requiredId,
  requireGraphQlObject,
  str,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgSearchParams,
  MfgSearchResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * The `SearchResultTypeEnum` values whose entities are members of `SearchResultObjectUnion`
 * (Component, Model, Folder, and the four item types for FILE). PROJECT is a valid filter value,
 * but a project is not in the union, so it is never requested.
 */
const RESULT_TYPES = ['COMPONENT', 'FILE', 'FOLDER', 'MODEL'] as const

const QUERY = `query SearchByHub($hubId: ID!, $searchCriteria: SearchInput, $pagination: PaginationInput) {
  searchByHub(hubId: $hubId, searchCriteria: $searchCriteria, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      name
      score
      matches { matchedPropertyId matchedText }
      searchResultObject {
        __typename
        ... on Component { id }
        ... on Folder { id }
        ... on Model { id }
        ... on BasicItem { id }
        ... on DesignItem { id }
        ... on DrawingItem { id }
        ... on ConfiguredDesignItem { id }
      }
    }
  }
}`

function parseResultTypes(value: unknown): string[] {
  const types =
    typeof value === 'string'
      ? value
          .split(/[,\n]/)
          .map((type) => type.trim().toUpperCase())
          .filter(Boolean)
      : []
  const unknown = types.filter((type) => !(RESULT_TYPES as readonly string[]).includes(type))
  if (unknown.length > 0) {
    throw new Error(
      `resultTypes must be from ${RESULT_TYPES.join(', ')}; got ${unknown.join(', ')}`
    )
  }
  return types.length > 0 ? types : [...RESULT_TYPES]
}

export const autodeskManufacturingDataModelSearchTool: ToolConfig<
  MfgSearchParams,
  MfgSearchResponse
> = {
  id: 'autodesk_manufacturing_data_model_search',
  name: 'Autodesk Manufacturing Data Model Search',
  description:
    'Search a Fusion hub by free text for components, models, files, and folders, ranked by relevance, with the properties that matched.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    hubId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hub ID from List Hubs (urn:adsk.ace:prod.scope:...)',
    },
    searchQuery: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Free text to search for, e.g. a part name or number',
    },
    resultTypes: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Comma-separated result types to return: ${RESULT_TYPES.join(', ')} (default: all four)`,
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Results per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => ({
      query: QUERY,
      variables: {
        hubId: requiredId(params.hubId, 'Hub ID'),
        searchCriteria: {
          query: requiredId(params.searchQuery, 'Search query'),
          desiredSearchResultTypes: parseResultTypes(params.resultTypes),
        },
        pagination: paginationInput(params.cursor, pageLimit(params.limit, 'limit')),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(data, 'searchByHub', 'Hub not found')
    )
    return {
      success: true,
      output: {
        results: results.map((result) => {
          const target = obj(result, 'searchResultObject')
          return {
            name: str(result.name),
            score: num(result.score),
            type: str(target?.__typename),
            id: str(target?.id),
            matches: (Array.isArray(result.matches) ? result.matches : [])
              .filter(isRecordLike)
              .map((match) => ({
                propertyId: str(match.matchedPropertyId),
                text: str(match.matchedText),
              })),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'Search results in this page',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Display name of the result' },
          score: {
            type: 'number',
            description: 'Relevance score (higher is better)',
            nullable: true,
          },
          type: {
            type: 'string',
            description:
              'Entity kind: Component, Model, Folder, DesignItem, DrawingItem, ConfiguredDesignItem, or BasicItem',
            nullable: true,
          },
          id: {
            type: 'string',
            description:
              'ID of the matched entity (componentId, modelId, folder ID, or item ID depending on type)',
            nullable: true,
          },
          matches: {
            type: 'array',
            description: 'Properties that matched the query',
            items: {
              type: 'object',
              properties: {
                propertyId: { type: 'string', description: 'Matched property definition ID' },
                text: { type: 'string', description: 'Matched text' },
              },
            },
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
