import { toStringOrNull } from '@sim/utils/coerce'
import {
  graphQlResults,
  obj,
  optionalText,
  propertyText,
  requiredId,
  requireGraphQlObject,
} from '@/tools/autodesk/graphql'
import { AUTODESK_ACCESS_TOKEN_PARAM, AUTODESK_USER_OAUTH } from '@/tools/autodesk/shared'
import type {
  MfgGetComponentParams,
  MfgGetComponentResponse,
  MfgProperty,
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
 * The `Component` property lists. `customProperties` and `baseProperties` take a
 * `PropertyFilterInput`; `allProperties` takes none. None of them paginate: each returns every
 * property at once.
 */
const PROPERTY_FIELDS = {
  all: 'allProperties',
  custom: 'customProperties',
  base: 'baseProperties',
} as const

type PropertyScope = keyof typeof PROPERTY_FIELDS

const PROPERTY_SELECTION =
  'results { name value displayValue definition { id specification units { name } } }'

function buildQuery(scope: PropertyScope): string {
  const field = PROPERTY_FIELDS[scope]
  const filterable = scope !== 'all'
  return `query GetComponent($componentId: ID!${filterable ? ', $filter: PropertyFilterInput' : ''}) {
  component(componentId: $componentId) {
    id
    name { value }
    partNumber { value }
    description { value }
    materialName { value }
    ${field}${filterable ? '(filter: $filter)' : ''} { ${PROPERTY_SELECTION} }
  }
}`
}

function parseScope(value: unknown): PropertyScope {
  const scope = optionalText(value)?.toLowerCase() ?? 'all'
  if (!Object.hasOwn(PROPERTY_FIELDS, scope)) {
    throw new Error(`propertyScope must be one of ${Object.keys(PROPERTY_FIELDS).join(', ')}`)
  }
  return scope as PropertyScope
}

function parseNames(value: unknown): string[] {
  if (typeof value !== 'string') return []
  return value
    .split(/[,\n]/)
    .map((name) => name.trim())
    .filter(Boolean)
}

function parseProperty(value: Record<string, unknown>): MfgProperty {
  const definition = obj(value, 'definition')
  return {
    name: toStringOrNull(value.name),
    value: value.value ?? null,
    displayValue: toStringOrNull(value.displayValue),
    definitionId: toStringOrNull(definition?.id),
    specification: toStringOrNull(definition?.specification),
    units: toStringOrNull(obj(definition, 'units')?.name),
  }
}

export const autodeskManufacturingDataModelGetComponentTool: ToolConfig<
  MfgGetComponentParams,
  MfgGetComponentResponse
> = {
  id: 'autodesk_manufacturing_data_model_get_component',
  name: 'Autodesk Manufacturing Data Model Get Component',
  description:
    "Get a component's name, part number, description, material, and its properties: all of them, or only the custom or base properties, optionally by name.",
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_USER_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    region: MFG_REGION_PARAM,
    componentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Component ID from Get Design or a Get BOM row',
    },
    propertyScope: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Which properties to return: all (default), custom (hub-defined, e.g. ERP ID), or base (built-in)',
    },
    propertyNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated property names to return, e.g. ERP ID. Works with the custom or base scope only',
    },
  },

  request: {
    url: MFG_DATA_MODEL_GRAPHQL_URL,
    method: 'POST',
    headers: mfgHeaders,
    body: (params) => {
      const scope = parseScope(params.propertyScope)
      const names = parseNames(params.propertyNames)
      if (names.length > 0 && scope === 'all') {
        throw new Error('Property Names needs the custom or base property scope')
      }
      return {
        query: buildQuery(scope),
        variables: {
          componentId: requiredId(params.componentId, 'Component ID'),
          ...(names.length > 0 ? { filter: { names } } : {}),
        },
      }
    },
  },
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response, params) => {
    const { data } = await readMfgGraphQl(response)
    const component = requireGraphQlObject(data, 'component', 'Component not found')
    const properties = component[PROPERTY_FIELDS[parseScope(params?.propertyScope)]]
    return {
      success: true,
      output: {
        id: toStringOrNull(component.id),
        name: propertyText(component.name),
        partNumber: propertyText(component.partNumber),
        description: propertyText(component.description),
        materialName: propertyText(component.materialName),
        properties: graphQlResults(properties).map(parseProperty),
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'Component ID' },
    name: { type: 'string', description: 'Component name', nullable: true },
    partNumber: { type: 'string', description: 'Part number', nullable: true },
    description: { type: 'string', description: 'Component description', nullable: true },
    materialName: { type: 'string', description: 'Material name', nullable: true },
    properties: {
      type: 'array',
      description: 'Component properties in the chosen scope',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name', nullable: true },
          value: {
            type: 'json',
            description: 'Raw property value (string, number, or boolean)',
            nullable: true,
          },
          displayValue: { type: 'string', description: 'Formatted value', nullable: true },
          definitionId: { type: 'string', description: 'Property definition ID', nullable: true },
          specification: {
            type: 'string',
            description: 'Data type, e.g. STRING',
            nullable: true,
          },
          units: { type: 'string', description: 'Unit name', nullable: true },
        },
      },
    },
  },
}
