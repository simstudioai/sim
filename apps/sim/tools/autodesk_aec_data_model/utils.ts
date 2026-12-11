import {
  autodeskGraphQlHeaders,
  graphQlResults,
  obj,
  optionalText,
  readAutodeskGraphQl,
  str,
} from '@/tools/autodesk/graphql'
import {
  AUTODESK_REGION_DROPDOWN_OPTIONS,
  AUTODESK_REGIONS,
  autodeskApiUrl,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type { AecElement, AecProperty } from '@/tools/autodesk_aec_data_model/types'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'

/** The AEC Data Model GraphQL endpoint. 3-legged (user) tokens only. */
export const AEC_DATA_MODEL_GRAPHQL_URL = autodeskApiUrl('/aec/graphql')

/** Documented page-size ceilings (developers_guide/pagination). */
export const AEC_PAGE_LIMITS = {
  hubs: 200,
  projects: 200,
  elementGroups: 100,
  elements: 500,
  properties: 500,
  distinctValues: 2000,
} as const

/** Distinct values returned per property definition when no limit is set (the documented default). */
export const AEC_DISTINCT_VALUES_DEFAULT = 200

/**
 * The region param of every AEC tool. AEC tools take only user connections, which carry no region,
 * so a blank region is US (the `region` header default on the graphqlendpoint page), never a
 * connection's region. The AEC hub object exposes no region, so it cannot be derived either.
 */
export const AEC_REGION_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-only',
  description: `Data center region of the hub: ${AUTODESK_REGIONS.join(', ')}. Defaults to US; a hub hosted elsewhere returns no data unless its region is set.`,
} as const satisfies ToolConfig['params'][string]

/** Region dropdown options for the AEC block: the blank option sends US. */
export const AEC_REGION_DROPDOWN_OPTIONS = AUTODESK_REGION_DROPDOWN_OPTIONS.map((option) =>
  option.id === '' ? { ...option, label: 'Default (US)' } : option
)

/** Headers for an AEC Data Model call. Every one of the 8 APS regions is supported. */
export function aecHeaders(params: { accessToken: string; region?: string }) {
  return autodeskGraphQlHeaders(params.accessToken, resolveAutodeskRegion(params.region))
}

const ACTIVATION_PATTERN = /activat|not enabled|not (?:been )?extracted/i

const ACTIVATION_HINT =
  'If this hub has not been set up for the AEC Data Model, an ACC account admin must activate "AEC Data Model" in Account Admin settings; only Revit 2024+ models published after activation are available.'

/** Adds the hub-activation hint to errors that name activation or extraction. */
function aecErrorHint(message: string): string | undefined {
  return ACTIVATION_PATTERN.test(message) ? ACTIVATION_HINT : undefined
}

/** Reads an AEC Data Model GraphQL response, surfacing `errors[]` as a failure. */
export function readAecGraphQl(response: Response) {
  return readAutodeskGraphQl(response, aecErrorHint)
}

/**
 * A category value as an RSQL literal. Values with spaces or RSQL syntax are single-quoted, as in
 * the documented `metadata.name=='X.rvt'`; a value holding a single quote cannot be expressed.
 */
function rsqlValue(value: string): string {
  if (value.includes("'")) throw new Error('Category must not contain a single quote')
  return /^[A-Za-z0-9_.-]+$/.test(value) ? value : `'${value}'`
}

/**
 * The `ElementFilterInput.query` for a category shortcut and/or a raw RSQL query. Both together
 * are joined with `and`, each side in parentheses. Returns `undefined` when neither is set.
 *
 * @see https://aps.autodesk.com/en/docs/aecdatamodel/v1/developers_guide/advanced-filtering/
 */
export function buildElementFilterQuery(category: unknown, query: unknown): string | undefined {
  const categoryText = optionalText(category)
  const queryText = optionalText(query)
  const categoryClause = categoryText
    ? `property.name.category==${rsqlValue(categoryText)}`
    : undefined
  if (categoryClause && queryText) return `(${categoryClause}) and (${queryText})`
  return categoryClause ?? queryText
}

/** Comma- or newline-separated property names, trimmed, blanks dropped. */
export function parsePropertyNames(value: unknown): string[] {
  if (typeof value !== 'string') return []
  return value
    .split(/[,\n]/)
    .map((name) => name.trim())
    .filter(Boolean)
}

/** A `PropertyFilterInput` from comma-separated names, or `undefined` for every property. */
export function propertyFilterInput(value: unknown): { names: string[] } | undefined {
  const names = parsePropertyNames(value)
  return names.length > 0 ? { names } : undefined
}

/**
 * The selection for one element in a list. Each element's `properties` is its first page
 * (100 by default), narrowed by `$propertyFilter` when set: the API rejects a request over 1000
 * points, and every returned element and property counts, so naming the properties keeps a large
 * page within the cap.
 */
export const AEC_ELEMENT_LIST_SELECTION = `id
      name
      alternativeIdentifiers { externalElementId revitElementId }
      properties(filter: $propertyFilter) { results { name value displayValue definition { id units { name } } } }`

/** One element of a list selected with {@link AEC_ELEMENT_LIST_SELECTION}. */
export function parseAecElement(element: Record<string, unknown>): AecElement {
  const identifiers = obj(element, 'alternativeIdentifiers')
  return {
    id: str(element.id),
    name: str(element.name),
    externalElementId: str(identifiers?.externalElementId),
    revitElementId: str(identifiers?.revitElementId),
    properties: parseAecProperties(element.properties),
  }
}

/**
 * One `Property { name value displayValue definition { id name specification units { name } } }`.
 * `value` is a custom scalar (a number, string, or array), so it is passed through as-is.
 */
function parseAecProperty(value: Record<string, unknown>): AecProperty {
  const definition = obj(value, 'definition')
  return {
    name: str(value.name),
    value: value.value ?? null,
    displayValue: str(value.displayValue),
    definitionId: str(definition?.id),
    definitionName: str(definition?.name),
    specification: str(definition?.specification),
    units: str(obj(definition, 'units')?.name),
  }
}

/** The `results` of a `Properties` object. */
export function parseAecProperties(value: unknown): AecProperty[] {
  return graphQlResults(value).map(parseAecProperty)
}

/** Output schema for one AEC element property. */
export const AEC_PROPERTY_OUTPUT = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Property name' },
    value: {
      type: 'json',
      description: 'Raw property value (number, string, or array, depending on the property)',
      nullable: true,
    },
    displayValue: { type: 'string', description: 'Formatted value', nullable: true },
    definitionId: {
      type: 'string',
      description: 'Property definition ID (e.g. autodesk.revit.parameter:...)',
      nullable: true,
    },
    definitionName: {
      type: 'string',
      description: 'Property definition name (selected by Get Element only)',
      nullable: true,
    },
    specification: {
      type: 'string',
      description: 'Property data specification (selected by Get Element only)',
      nullable: true,
    },
    units: { type: 'string', description: 'Unit name', nullable: true },
  },
} as const satisfies ToolOutputProperty['items']

/** Output schema for one element of a list. */
export const AEC_ELEMENT_OUTPUT = {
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
      description: 'Element properties (first page, up to 100; only the named ones when filtered)',
      items: AEC_PROPERTY_OUTPUT,
    },
  },
} as const satisfies ToolOutputProperty['items']

/** The `propertyNames` param of the element list tools. */
export const AEC_PROPERTY_NAMES_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description:
    'Comma-separated property names to return per element, e.g. Length, Area (default: the first 100). Naming them keeps large pages under the 1000-point query limit',
} as const satisfies ToolConfig['params'][string]

/** The page-size description of an element list, naming the 1000-point query cap. */
export const AEC_ELEMENT_LIMIT_DESCRIPTION = `Elements per page (1-${AEC_PAGE_LIMITS.elements}, default 50). Autodesk rejects a query over 1000 points; if a page fails with GRAPHQL_VALIDATION_FAILED, lower this or set Property Names`
