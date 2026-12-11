import { toStringOrNull } from '@sim/utils/coerce'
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
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  AecGetDistinctPropertyValuesParams,
  AecGetDistinctPropertyValuesResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_DISTINCT_VALUES_DEFAULT,
  AEC_PAGE_LIMITS,
  AEC_REGION_PARAM,
  aecHeaders,
  buildElementFilterQuery,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetDistinctPropertyValues($elementGroupId: ID!, $name: String!, $filter: ElementFilterInput, $pagination: PaginationInput, $valuesLimit: Int) {
  distinctPropertyValuesInElementGroupByName(elementGroupId: $elementGroupId, name: $name, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results { definition { id } values(limit: $valuesLimit) { value count } }
  }
}`

export const autodeskAecDataModelGetDistinctPropertyValuesTool: ToolConfig<
  AecGetDistinctPropertyValuesParams,
  AecGetDistinctPropertyValuesResponse
> = {
  id: 'autodesk_aec_data_model_get_distinct_property_values',
  name: 'Autodesk AEC Data Model Get Distinct Property Values',
  description:
    'Count the distinct values of a property by name across an element group, optionally filtered by category or an RSQL query (e.g. how many walls use each material).',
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
    propertyName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Property name, e.g. Structural Material',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Revit category to count within, e.g. Walls',
    },
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RSQL element filter. Joined to Category with and',
    },
    valuesLimit: limitParam(
      `Distinct values to return per property definition (1-${AEC_PAGE_LIMITS.distinctValues}, default ${AEC_DISTINCT_VALUES_DEFAULT})`
    ),
    cursor: CURSOR_PARAM,
    limit: limitParam('Property definitions per page (a name can match several definitions)'),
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
          name: requiredId(params.propertyName, 'Property name'),
          filter: query ? { query } : undefined,
          pagination: paginationInput(params.cursor, pageLimit(params.limit, 'limit')),
          valuesLimit:
            pageLimit(params.valuesLimit, 'valuesLimit', AEC_PAGE_LIMITS.distinctValues) ??
            AEC_DISTINCT_VALUES_DEFAULT,
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(
      data.distinctPropertyValuesInElementGroupByName
    )
    return {
      success: true,
      output: {
        results: results.map((entry) => ({
          definitionId: toStringOrNull(obj(entry, 'definition')?.id),
          values: (Array.isArray(entry.values) ? entry.values : [])
            .filter(isRecordLike)
            .map((item) => ({ value: item.value ?? null, count: num(item.count) })),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description: 'One entry per property definition matching the name',
      items: {
        type: 'object',
        properties: {
          definitionId: { type: 'string', description: 'Property definition ID', nullable: true },
          values: {
            type: 'array',
            description: 'Distinct values with how many elements hold each',
            items: {
              type: 'object',
              properties: {
                value: { type: 'json', description: 'The property value' },
                count: { type: 'number', description: 'Number of elements with this value' },
              },
            },
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
