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
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  AecListReferencingElementsParams,
  AecListReferencingElementsResponse,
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

const QUERY = `query GetReferencingElements($elementId: ID!, $name: String!, $filter: ElementFilterInput, $pagination: PaginationInput, $propertyFilter: PropertyFilterInput) {
  elementAtTip(elementId: $elementId) {
    referencedBy(name: $name, filter: $filter, pagination: $pagination) {
      totalCount
      pagination { cursor pageSize }
      results {
        ${AEC_ELEMENT_LIST_SELECTION}
      }
    }
  }
}`

/**
 * `Element.referencedBy(name:)`: the elements whose reference called `name` points at this one,
 * such as the instances of a type (`Type`) or the elements on a level (`Level`).
 */
export const autodeskAecDataModelListReferencingElementsTool: ToolConfig<
  AecListReferencingElementsParams,
  AecListReferencingElementsResponse
> = {
  id: 'autodesk_aec_data_model_list_referencing_elements',
  name: 'Autodesk AEC Data Model List Referencing Elements',
  description:
    'List the elements that reference an element through a named relationship, such as the instances of a type (Type) or the elements on a level (Level), optionally filtered by category or an RSQL query.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AEC_REGION_PARAM,
    elementId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the referenced element, e.g. a type or level (from Query Elements)',
    },
    referenceName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Relationship name, e.g. Type, Level, or Reference Level (the reference names Get Element returns)',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Revit category to keep, e.g. Ducts. Adds property.name.category==<category>',
    },
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RSQL filter on the referencing elements. Joined to Category with and',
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
          elementId: requiredId(params.elementId, 'Element ID'),
          name: requiredId(params.referenceName, 'Reference name'),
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
    const element = requireGraphQlObject(data, 'elementAtTip', 'Element not found')
    const { results, nextCursor, pageSize } = graphQlList(element.referencedBy)
    return {
      success: true,
      output: {
        totalCount: num(obj(element, 'referencedBy')?.totalCount),
        elements: results.map(parseAecElement),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    totalCount: {
      type: 'number',
      description: 'Total number of referencing elements matching the filter',
      nullable: true,
    },
    elements: {
      type: 'array',
      description: 'Referencing elements in this page',
      items: AEC_ELEMENT_OUTPUT,
    },
    ...PAGINATION_OUTPUTS,
  },
}
