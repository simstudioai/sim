import {
  bool,
  CURSOR_PARAM,
  graphQlList,
  limitParam,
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
  AecListPropertyDefinitionsParams,
  AecListPropertyDefinitionsResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  aecHeaders,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetPropertyDefinitions($elementGroupId: ID!, $filter: PropertyDefinitionFilterInput, $pagination: PaginationInput) {
  propertyDefinitionsByElementGroup(elementGroupId: $elementGroupId, filter: $filter, pagination: $pagination) {
    pagination { cursor pageSize }
    results { id name specification description isHidden isReadOnly units { name } }
  }
}`

/** Comma- or newline-separated names, trimmed, blanks dropped. */
function parseNames(value: unknown): string[] {
  if (typeof value !== 'string') return []
  return value
    .split(/[,\n]/)
    .map((name) => name.trim())
    .filter(Boolean)
}

export const autodeskAecDataModelListPropertyDefinitionsTool: ToolConfig<
  AecListPropertyDefinitionsParams,
  AecListPropertyDefinitionsResponse
> = {
  id: 'autodesk_aec_data_model_list_property_definitions',
  name: 'Autodesk AEC Data Model List Property Definitions',
  description:
    'List the property definitions (name, ID, data type, units) used by the elements of an element group.',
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
    propertyNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated property names to return, e.g. Length, Width (default: all)',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('Property definitions per page (e.g. 100)'),
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: (params) => {
      const names = parseNames(params.propertyNames)
      return {
        query: QUERY,
        variables: {
          elementGroupId: requiredId(params.elementGroupId, 'Element group ID'),
          filter: names.length > 0 ? { names } : undefined,
          pagination: paginationInput(params.cursor, pageLimit(params.limit, 'limit')),
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const { results, nextCursor, pageSize } = graphQlList(data.propertyDefinitionsByElementGroup)
    return {
      success: true,
      output: {
        propertyDefinitions: results.map((definition) => ({
          id: str(definition.id),
          name: str(definition.name),
          specification: str(definition.specification),
          description: str(definition.description),
          isHidden: bool(definition.isHidden),
          isReadOnly: bool(definition.isReadOnly),
          units: str(obj(definition, 'units')?.name),
        })),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    propertyDefinitions: {
      type: 'array',
      description: 'Property definitions in this page',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description:
              'Property definition ID, usable in filters as property.id.<id> (e.g. autodesk.revit.parameter:...)',
          },
          name: { type: 'string', description: 'Property name' },
          specification: { type: 'string', description: 'Data specification', nullable: true },
          description: { type: 'string', description: 'Description', nullable: true },
          isHidden: {
            type: 'boolean',
            description: 'Whether the property is hidden',
            nullable: true,
          },
          isReadOnly: {
            type: 'boolean',
            description: 'Whether the property is read-only',
            nullable: true,
          },
          units: { type: 'string', description: 'Unit name', nullable: true },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
