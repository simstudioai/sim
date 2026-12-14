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
  AecQueryProjectElementsParams,
  AecQueryProjectElementsResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_ELEMENT_LIMIT_DESCRIPTION,
  AEC_ELEMENT_LIST_SELECTION,
  AEC_ELEMENT_OUTPUT,
  AEC_PAGE_LIMITS,
  AEC_PROPERTY_NAMES_PARAM,
  AEC_REGION_PARAM,
  aecHeaders,
  buildElementFilterQuery,
  parseAecElement,
  propertyFilterInput,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetElementsByProject($projectId: ID!, $filter: ElementFilterInput, $pagination: PaginationInput, $propertyFilter: PropertyFilterInput) {
  elementsByProject(projectId: $projectId, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      ${AEC_ELEMENT_LIST_SELECTION}
      elementGroup { id name }
    }
  }
}`

/** `elementsByProject` searches every element group (model) of a project in one query. */
export const autodeskAecDataModelQueryProjectElementsTool: ToolConfig<
  AecQueryProjectElementsParams,
  AecQueryProjectElementsResponse
> = {
  id: 'autodesk_aec_data_model_query_project_elements',
  name: 'Autodesk AEC Data Model Query Project Elements',
  description:
    'Query elements across every model in an AEC Data Model project, filtered by category and/or an RSQL property query, with the model each element belongs to.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AEC_REGION_PARAM,
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'AEC Data Model project ID from List Projects',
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
        "RSQL filter, e.g. 'property.name.Element Context'==Instance. Joined to Category with and",
    },
    propertyNames: AEC_PROPERTY_NAMES_PARAM,
    cursor: CURSOR_PARAM,
    limit: limitParam(AEC_ELEMENT_LIMIT_DESCRIPTION),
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
          projectId: requiredId(params.projectId, 'Project ID'),
          filter: query ? { query } : undefined,
          pagination: paginationInput(
            params.cursor,
            pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.elements)
          ),
          propertyFilter: propertyFilterInput(params.propertyNames),
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      requireGraphQlObject(data, 'elementsByProject', 'Project not found')
    )
    return {
      success: true,
      output: {
        elements: results.map((element) => {
          const group = obj(element, 'elementGroup')
          return {
            ...parseAecElement(element),
            elementGroupId: toStringOrNull(group?.id),
            elementGroupName: toStringOrNull(group?.name),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    elements: {
      type: 'array',
      description: 'Elements in this page',
      items: {
        ...AEC_ELEMENT_OUTPUT,
        properties: {
          ...AEC_ELEMENT_OUTPUT.properties,
          elementGroupId: {
            type: 'string',
            description: 'Element group (model) the element belongs to',
            nullable: true,
          },
          elementGroupName: {
            type: 'string',
            description: 'Name of the element group (model file)',
            nullable: true,
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
