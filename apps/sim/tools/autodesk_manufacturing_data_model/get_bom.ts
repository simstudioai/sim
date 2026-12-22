import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import {
  CURSOR_PARAM,
  graphQlList,
  limitParam,
  num,
  obj,
  optionalText,
  pageLimit,
  PAGINATION_OUTPUTS,
  paginationInput,
  propertyText,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgComponentSummary,
  MfgGetBomParams,
  MfgGetBomResponse,
} from '@/tools/autodesk_manufacturing_data_model/types'
import {
  MFG_DATA_MODEL_GRAPHQL_URL,
  MFG_REGION_PARAM,
  mfgHeaders,
  readMfgGraphQl,
} from '@/tools/autodesk_manufacturing_data_model/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** `BOMCompositionEnum`; RELEASED and PENDING need the Fusion Manage extension. */
const BOM_COMPOSITIONS = ['WORKING', 'RELEASED', 'PENDING'] as const

const DEFAULT_DEPTH = 1

const BOM_SELECTION = `id name { value } partNumber { value } hasChildren componentState
    bomRelations(depth: $depth, pagination: $pagination) {
      pagination { cursor pageSize }
      results {
        id sequenceNumber
        quantityProperty { value displayValue }
        toComponentState
        toComponent { id name { value } partNumber { value } hasChildren primaryModel { id } }
      }
    }`

const BOM_BY_COMPONENT_QUERY = `query GetBom($componentId: ID!, $composition: BOMCompositionEnum, $depth: Int, $pagination: PaginationInput) {
  component(componentId: $componentId, composition: $composition) {
    ${BOM_SELECTION}
  }
}`

const BOM_BY_STATE_QUERY = `query GetBomFromState($state: String!, $depth: Int, $pagination: PaginationInput) {
  componentFromState(state: $state) {
    ${BOM_SELECTION}
  }
}`

function parseComponent(value: Record<string, unknown>): MfgComponentSummary {
  return {
    id: toStringOrNull(value.id),
    name: propertyText(value.name),
    partNumber: propertyText(value.partNumber),
    hasChildren: toBooleanOrNull(value.hasChildren),
  }
}

function parseDepth(value: unknown): number {
  const text = typeof value === 'string' ? value.trim() : value
  if (text === undefined || text === null || text === '') return DEFAULT_DEPTH
  const depth = typeof text === 'number' ? text : Number(text)
  if (!Number.isSafeInteger(depth) || depth < 0) {
    throw new Error('depth must be a whole number of 0 or more (0 returns the whole tree)')
  }
  return depth
}

function parseComposition(value: unknown): string | undefined {
  const composition = optionalText(value)?.toUpperCase()
  if (!composition) return undefined
  if (!(BOM_COMPOSITIONS as readonly string[]).includes(composition)) {
    throw new Error(`composition must be one of ${BOM_COMPOSITIONS.join(', ')}`)
  }
  return composition
}

const COMPONENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Component ID' },
  name: { type: 'string', description: 'Component name', nullable: true },
  partNumber: { type: 'string', description: 'Part number', nullable: true },
  hasChildren: {
    type: 'boolean',
    description: 'Whether the component has child components',
    nullable: true,
  },
} as const

export const autodeskManufacturingDataModelGetBomTool: ToolConfig<
  MfgGetBomParams,
  MfgGetBomResponse
> = {
  id: 'autodesk_manufacturing_data_model_get_bom',
  name: 'Autodesk Manufacturing Data Model Get BOM',
  description:
    "Get a component's bill of materials: its child components with quantities and sequence numbers, one level at a time or the whole tree.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    componentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Component ID from Get Design; required unless Component State is given',
    },
    componentState: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "A child's toComponentState from a previous BOM page, to read that child's BOM (used instead of Component ID)",
    },
    composition: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'BOM composition: WORKING (default), RELEASED, or PENDING (the last two need Fusion Manage). Ignored with Component State',
    },
    depth: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Levels to return: 1 (default) for direct children, 0 for the whole tree flattened',
    },
    cursor: CURSOR_PARAM,
    limit: limitParam('BOM relations per page'),
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      const depth = parseDepth(params.depth)
      const pagination = paginationInput(params.cursor, pageLimit(params.limit, 'limit'))
      const state = optionalText(params.componentState)
      if (state) {
        return { query: BOM_BY_STATE_QUERY, variables: { state, depth, pagination } }
      }
      const componentId = optionalText(params.componentId)
      if (!componentId) throw new Error('Provide a Component ID or a Component State')
      return {
        query: BOM_BY_COMPONENT_QUERY,
        variables: {
          componentId,
          composition: parseComposition(params.composition),
          depth,
          pagination,
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const { data } = await readMfgGraphQl(response)
    const component = obj(data, 'componentFromState') ?? obj(data, 'component')
    if (!component) throw new Error('Component not found')
    const { results, nextCursor, pageSize } = graphQlList(component.bomRelations)
    return {
      success: true,
      output: {
        component: {
          ...parseComponent(component),
          componentState: toStringOrNull(component.componentState),
        },
        relations: results.map((relation) => {
          const quantity = obj(relation, 'quantityProperty')
          const child = obj(relation, 'toComponent')
          return {
            id: toStringOrNull(relation.id),
            sequenceNumber: num(relation.sequenceNumber),
            quantity: quantity?.value ?? null,
            quantityDisplay: toStringOrNull(quantity?.displayValue),
            toComponentState: toStringOrNull(relation.toComponentState),
            toComponent: child
              ? {
                  ...parseComponent(child),
                  modelId: toStringOrNull(obj(child, 'primaryModel')?.id),
                }
              : null,
          }
        }),
        nextCursor,
        pageSize,
      },
    }
  },

  outputs: {
    component: {
      type: 'object',
      description: 'The component whose BOM was read',
      properties: {
        ...COMPONENT_OUTPUT_PROPERTIES,
        componentState: {
          type: 'string',
          description: 'Opaque state that pins this component at this point in time',
          nullable: true,
        },
      },
    },
    relations: {
      type: 'array',
      description: 'BOM rows in this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'BOM relation ID' },
          sequenceNumber: { type: 'number', description: 'Row sequence number', nullable: true },
          quantity: { type: 'json', description: 'Quantity value', nullable: true },
          quantityDisplay: { type: 'string', description: 'Formatted quantity', nullable: true },
          toComponentState: {
            type: 'string',
            description: "Pass as Component State to read this child's BOM",
            nullable: true,
          },
          toComponent: {
            type: 'object',
            description: 'The child component',
            nullable: true,
            properties: {
              ...COMPONENT_OUTPUT_PROPERTIES,
              modelId: {
                type: 'string',
                description:
                  "ID of the child's primary CAD model, for Get Physical Properties; null when it has no CAD model",
                nullable: true,
              },
            },
          },
        },
      },
    },
    ...PAGINATION_OUTPUTS,
  },
}
