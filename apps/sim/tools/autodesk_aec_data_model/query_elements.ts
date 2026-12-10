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
  str,
} from '@/tools/autodesk/graphql'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_REGION_PARAM,
  AUTODESK_USER_OAUTH,
} from '@/tools/autodesk/shared'
import type {
  AecQueryElementsParams,
  AecQueryElementsResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_PAGE_LIMITS,
  AEC_PROPERTY_OUTPUT,
  aecHeaders,
  buildElementFilterQuery,
  parseAecProperties,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetElements($elementGroupId: ID!, $filter: ElementFilterInput, $pagination: PaginationInput) {
  elementsByElementGroup(elementGroupId: $elementGroupId, filter: $filter, pagination: $pagination) {
    totalCount
    pagination { cursor pageSize }
    results {
      id
      name
      alternativeIdentifiers { externalElementId revitElementId }
      properties { results { name value displayValue definition { id units { name } } } }
    }
  }
}`

export const autodeskAecDataModelQueryElementsTool: ToolConfig<
  AecQueryElementsParams,
  AecQueryElementsResponse
> = {
  id: 'autodesk_aec_data_model_query_elements',
  name: 'Autodesk AEC Data Model Query Elements',
  description:
    'Query the elements of an element group (a Revit model) with their properties, filtered by category and/or an RSQL property query.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AUTODESK_REGION_PARAM,
    elementGroupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Element group ID from List Element Groups',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Revit category to keep, e.g. Walls, Doors, Windows. Adds property.name.category==<category> to the filter',
    },
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "RSQL filter, e.g. property.name.Length>5.0 or 'property.name.Element Context'==Instance. Joined to Category with and",
    },
    cursor: CURSOR_PARAM,
    limit: limitParam(`Elements per page (1-${AEC_PAGE_LIMITS.elements}, default 50)`),
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: (params) => {
      const query = buildElementFilterQuery(params.category, params.filterQuery)
      return {
        query: QUERY,
        variables: {
          elementGroupId: requiredId(params.elementGroupId, 'Element group ID'),
          filter: query ? { query } : undefined,
          pagination: paginationInput(
            params.cursor,
            pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.elements)
          ),
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(data.elementsByElementGroup)
    return {
      success: true,
      output: {
        totalCount: num(obj(data, 'elementsByElementGroup')?.totalCount),
        elements: results.map((element) => {
          const identifiers = obj(element, 'alternativeIdentifiers')
          return {
            id: str(element.id),
            name: str(element.name),
            externalElementId: str(identifiers?.externalElementId),
            revitElementId: str(identifiers?.revitElementId),
            properties: parseAecProperties(element.properties),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    totalCount: {
      type: 'number',
      description: 'Total number of elements matching the filter',
      nullable: true,
    },
    elements: {
      type: 'array',
      description: 'Elements in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Element ID' },
          name: { type: 'string', description: 'Element name' },
          externalElementId: {
            type: 'string',
            description: 'Element ID in the source application (Revit UniqueId)',
            nullable: true,
          },
          revitElementId: { type: 'string', description: 'Revit element ID', nullable: true },
          properties: {
            type: 'array',
            description: 'Element properties (first page, up to 100)',
            items: AEC_PROPERTY_OUTPUT,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
