import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import {
  limitParam,
  num,
  obj,
  pageLimit,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  AecGetDistinctPropertyValuesByIdParams,
  AecGetDistinctPropertyValuesByIdResponse,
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

const QUERY = `query GetDistinctPropertyValuesById($elementGroupId: ID!, $propertyDefinitionId: ID!, $filter: ElementFilterInput, $valuesLimit: Int) {
  distinctPropertyValuesInElementGroupById(elementGroupId: $elementGroupId, propertyDefinitionId: $propertyDefinitionId, filter: $filter) {
    definition { id }
    values(limit: $valuesLimit) { value count }
  }
}`

/**
 * Counts by exact property definition ID. Unlike the by-name query, one name cannot match several
 * definitions here, and the result is a single list (the values are not paginated).
 */
export const autodeskAecDataModelGetDistinctPropertyValuesByIdTool: ToolConfig<
  AecGetDistinctPropertyValuesByIdParams,
  AecGetDistinctPropertyValuesByIdResponse
> = {
  id: 'autodesk_aec_data_model_get_distinct_property_values_by_id',
  name: 'Autodesk AEC Data Model Get Distinct Property Values by ID',
  description:
    'Count the distinct values of one property definition (by its exact ID) across an element group, optionally filtered by category or an RSQL query.',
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
    propertyDefinitionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Property definition ID from List Property Definitions, e.g. autodesk.revit.parameter:parameter.elemFamilyName-2.0.0',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Revit category to count within, e.g. Doors',
    },
    filterQuery: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'RSQL element filter. Joined to Category with and',
    },
    valuesLimit: limitParam(
      `Distinct values to return (1-${AEC_PAGE_LIMITS.distinctValues}, default ${AEC_DISTINCT_VALUES_DEFAULT})`
    ),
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
          propertyDefinitionId: requiredId(params.propertyDefinitionId, 'Property definition ID'),
          filter: query ? { query } : undefined,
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
    const result = requireGraphQlObject(
      data,
      'distinctPropertyValuesInElementGroupById',
      'No distinct values were returned for this property definition'
    )
    return {
      success: true,
      output: {
        definitionId: toStringOrNull(obj(result, 'definition')?.id),
        values: (Array.isArray(result.values) ? result.values : [])
          .filter(isRecordLike)
          .map((item) => ({ value: item.value ?? null, count: num(item.count) })),
      },
    }
  },

  outputs: {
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
}
