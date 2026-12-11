import { toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  graphQlResults,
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
  AecGetElementParams,
  AecGetElementResponse,
} from '@/tools/autodesk_aec_data_model/types'
import {
  AEC_DATA_MODEL_GRAPHQL_URL,
  AEC_PAGE_LIMITS,
  AEC_PROPERTY_OUTPUT,
  AEC_REGION_PARAM,
  aecHeaders,
  parseAecProperties,
  readAecGraphQl,
} from '@/tools/autodesk_aec_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const QUERY = `query GetElementAtTip($elementId: ID!, $propertiesPagination: PaginationInput) {
  elementAtTip(elementId: $elementId) {
    id
    name
    elementGroup { id name }
    properties(pagination: $propertiesPagination) {
      pagination { cursor pageSize }
      results { name value displayValue definition { id name specification units { name } } }
    }
    references { results { name displayValue value { id name } } }
  }
}`

export const autodeskAecDataModelGetElementTool: ToolConfig<
  AecGetElementParams,
  AecGetElementResponse
> = {
  id: 'autodesk_aec_data_model_get_element',
  name: 'Autodesk AEC Data Model Get Element',
  description:
    'Get the latest version of one element with its properties (paged) and the elements it references, such as its type and level.',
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
      description: 'Element ID from Query Elements',
    },
    cursor: {
      ...CURSOR_PARAM,
      description: 'Properties cursor from a previous call (its nextCursor) to continue from',
    },
    limit: limitParam(`Properties per page (1-${AEC_PAGE_LIMITS.properties}, default 100)`),
  },

  request: {
    url: AEC_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: aecHeaders,
    body: (params) => ({
      query: QUERY,
      variables: {
        elementId: requiredId(params.elementId, 'Element ID'),
        propertiesPagination: paginationInput(
          params.cursor,
          pageLimit(params.limit, 'limit', AEC_PAGE_LIMITS.properties)
        ),
      },
    }),
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readAecGraphQl(response)
    const element = requireGraphQlObject(data, 'elementAtTip', 'Element not found')
    const group = obj(element, 'elementGroup')
    const { nextCursor, pageSize } = graphQlList(element.properties)
    return {
      success: true,
      output: {
        id: toStringOrNull(element.id),
        name: toStringOrNull(element.name),
        elementGroupId: toStringOrNull(group?.id),
        elementGroupName: toStringOrNull(group?.name),
        properties: parseAecProperties(element.properties),
        references: graphQlResults(element.references).map((reference) => {
          const target = obj(reference, 'value')
          return {
            name: toStringOrNull(reference.name),
            displayValue: toStringOrNull(reference.displayValue),
            elementId: toStringOrNull(target?.id),
            elementName: toStringOrNull(target?.name),
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Element ID' },
    name: { type: 'string', description: 'Element name' },
    elementGroupId: { type: 'string', description: 'Element group ID', nullable: true },
    elementGroupName: { type: 'string', description: 'Element group name', nullable: true },
    properties: {
      type: 'array',
      description: 'Element properties in this page',
      items: AEC_PROPERTY_OUTPUT,
    },
    references: {
      type: 'array',
      description:
        'Elements this element references (first page), e.g. its Type or Level; pass a referenced element to List Referencing Elements to go the other way',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Relationship name, e.g. Type or Level' },
          displayValue: { type: 'string', description: 'Display value', nullable: true },
          elementId: { type: 'string', description: 'Referenced element ID', nullable: true },
          elementName: { type: 'string', description: 'Referenced element name', nullable: true },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
