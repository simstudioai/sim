import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
  PAGINATION_OUTPUTS,
  pageLimit,
  paginationInput,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  AecQueryElementsParams,
  AecQueryElementsResponse,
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

const QUERY = `query GetElements($elementGroupId: ID!, $filter: ElementFilterInput, $pagination: PaginationInput, $propertyFilter: PropertyFilterInput) {
  elementsByElementGroup(elementGroupId: $elementGroupId, filter: $filter, pagination: $pagination) {
    totalCount
    pagination { cursor pageSize }
    results {
      ${AEC_ELEMENT_LIST_SELECTION}
    }
  }
}`

/** Autodesk fills `totalCount` only for the tip query, so the version query does not ask for it. */
const AT_VERSION_QUERY = `query GetElementsAtVersion($elementGroupId: ID!, $versionNumber: Int!, $filter: ElementFilterInput, $pagination: PaginationInput, $propertyFilter: PropertyFilterInput) {
  elementsByElementGroupAtVersion(elementGroupId: $elementGroupId, versionNumber: $versionNumber, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results {
      ${AEC_ELEMENT_LIST_SELECTION}
    }
  }
}`

/** A published element group version number, or undefined for the tip. */
function parseVersionNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const version = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(version) || version < 1) {
    throw new Error('versionNumber must be a whole number of 1 or more')
  }
  return version
}

export const autodeskAecDataModelQueryElementsTool: ToolConfig<
  AecQueryElementsParams,
  AecQueryElementsResponse
> = {
  id: 'autodesk_aec_data_model_query_elements',
  name: 'Autodesk AEC Data Model Query Elements',
  description:
    'Query the elements of an element group (a Revit model) with their properties, filtered by category and/or an RSQL property query. Set a version number to read an earlier published version instead of the latest.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: AEC_REGION_PARAM,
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
    versionNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Published element group version to read (the version number from List Element Groups). Empty reads the latest version',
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
      const versionNumber = parseVersionNumber(params.versionNumber)
      return {
        query: versionNumber === undefined ? QUERY : AT_VERSION_QUERY,
        variables: {
          elementGroupId: requiredId(params.elementGroupId, 'Element group ID'),
          ...(versionNumber === undefined ? {} : { versionNumber }),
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

  transformResponse: async (response, params) => {
    const { data } = await readAecGraphQl(response)
    const root =
      parseVersionNumber(params?.versionNumber) === undefined
        ? 'elementsByElementGroup'
        : 'elementsByElementGroupAtVersion'
    const page = requireGraphQlObject(data, root, 'Element group or version not found')
    const { results, nextCursor, pageSize } = graphQlList(page)
    return {
      success: true,
      output: {
        totalCount: num(page.totalCount),
        elements: results.map(parseAecElement),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    totalCount: {
      type: 'number',
      description:
        'Total number of elements matching the filter (null when a version number is set)',
      nullable: true,
    },
    elements: {
      type: 'array',
      description: 'Elements in this page',
      items: AEC_ELEMENT_OUTPUT,
    },
    ...PAGINATION_OUTPUTS,
  },
}
