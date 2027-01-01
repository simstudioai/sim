import { toBooleanFromInput } from '@sim/utils/coerce'
import { filterUndefined } from '@sim/utils/object'
import type { LookerQueryDefinitionParams } from '@/tools/looker/types'
import { lookerText } from '@/tools/looker/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/**
 * The fields that define a query (`WriteQuery`), shared by Create Query and Run Inline Query.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/types/Query
 */
export const lookerQueryDefinitionParams = {
  model: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'LookML model name, such as "thelook"',
  },
  view: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Explore name in the model, such as "orders"',
  },
  fields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Fields to select, as an array or comma-separated list of view.field names (e.g. ["orders.created_date", "orders.count"])',
  },
  filters: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Filters as an object of field name to Looker filter expression (e.g. {"orders.created_date": "last 7 days", "orders.status": "complete"})',
  },
  filterExpression: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom filter expression in Looker expression syntax',
  },
  sorts: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Sorts as an array or comma-separated list; add " desc" for descending (e.g. ["orders.count desc"])',
  },
  pivots: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Fields to pivot on, as an array or comma-separated list',
  },
  queryTimezone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Time zone to run the query in, such as "America/Los_Angeles"',
  },
  dynamicFields: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom fields and table calculations, as the JSON text Looker stores',
  },
  total: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Compute column totals',
  },
} as const satisfies ToolConfig['params']

function fieldList(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const entries = readListEntries(value, `${label} must be a JSON array or comma-separated list`)
  if (!Array.isArray(entries)) {
    throw new Error(`${label} must be a JSON array or comma-separated list`)
  }
  const names = entries.map((entry) => {
    if (typeof entry !== 'string') throw new Error(`${label} must list field names as text`)
    return entry.trim()
  })
  const kept = names.filter((name) => name !== '')
  return kept.length ? kept : undefined
}

function filterObject(value: unknown): Record<string, string> | undefined {
  const message = 'Filters must be a JSON object of field name to filter expression'
  const filters = readJsonObject(value, message)
  if (!filters) return undefined
  return Object.fromEntries(
    Object.entries(filters).map(([field, expression]) => {
      if (typeof expression !== 'string' && typeof expression !== 'number') {
        throw new Error(message)
      }
      return [field, String(expression)]
    })
  )
}

/** The `WriteQuery` body for the definition params; `limit` is the query's own row limit. */
export function lookerQueryBody(params: LookerQueryDefinitionParams, limit?: string) {
  const model = lookerText(params.model)
  const view = lookerText(params.view)
  if (!model) throw new Error('Model is required')
  if (!view) throw new Error('Explore is required')
  return filterUndefined({
    model,
    view,
    fields: fieldList(params.fields, 'Fields'),
    filters: filterObject(params.filters),
    filter_expression: lookerText(params.filterExpression),
    sorts: fieldList(params.sorts, 'Sorts'),
    pivots: fieldList(params.pivots, 'Pivots'),
    limit,
    query_timezone: lookerText(params.queryTimezone),
    dynamic_fields: lookerText(params.dynamicFields),
    total: toBooleanFromInput(params.total),
  })
}
