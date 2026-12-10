import {
  autodeskGraphQlHeaders,
  graphQlResults,
  obj,
  optionalText,
  readAutodeskGraphQl,
  str,
} from '@/tools/autodesk/graphql'
import { autodeskApiUrl, resolveAutodeskRegion } from '@/tools/autodesk/shared'
import type { AecProperty } from '@/tools/autodesk_aec_data_model/types'
import type { ToolOutputProperty } from '@/tools/types'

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

/** Headers for an AEC Data Model call. Every one of the 8 APS regions is supported. */
export function aecHeaders(params: { accessToken: string; region?: string }) {
  return autodeskGraphQlHeaders(params.accessToken, resolveAutodeskRegion(params.region))
}

const ACTIVATION_PATTERN =
  /activat|not enabled|not (?:been )?extracted|forbidden|unauthori[sz]ed|not authori[sz]ed|access denied|permission|not allowed/i

const ACTIVATION_HINT =
  'If this hub has not been set up for the AEC Data Model, an ACC account admin must activate "AEC Data Model" in Account Admin settings; only Revit 2024+ models published after activation are available.'

/** Adds the hub-activation hint to errors that point at missing access or data. */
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
