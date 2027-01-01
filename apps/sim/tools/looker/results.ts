import { toBooleanFromInput } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import type { LookerRunOptionParams, LookerRunResultOutput } from '@/tools/looker/types'
import { lookerHeaders, lookerInteger } from '@/tools/looker/utils'
import type { OutputProperty, ToolConfig } from '@/tools/types'

/**
 * Result formats a run returns as text or JSON. Looker also offers `json_detail` (legacy), `xlsx`,
 * `png`, and `jpg`; the binary ones would need file handling and are not offered.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/run_query
 */
const LOOKER_RESULT_FORMATS = ['json', 'json_bi', 'csv', 'txt', 'md', 'html', 'sql'] as const

type LookerResultFormat = (typeof LOOKER_RESULT_FORMATS)[number]

const JSON_FORMATS: ReadonlySet<string> = new Set(['json', 'json_bi'])

export const lookerRunOptionParams = {
  resultFormat: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Result format: json (rows as objects, the default), json_bi (rows plus field metadata), csv, txt (tab-separated), md, html, or sql (the generated SQL, without running it)',
  },
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Row limit; replaces the limit saved on the query. Results larger than 10 MB fail, so keep it modest',
  },
  applyFormatting: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Apply the value formats defined in the model to each result',
  },
  applyVis: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Apply the visualization options to the results',
  },
  cache: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Get results from the cache when available',
  },
  cacheOnly: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Return cached results even if they have expired',
  },
  forceProduction: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Use production models even if the API user is in Development Mode',
  },
  serverTableCalcs: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Compute table calculations on the server',
  },
} as const satisfies ToolConfig['params']

/** The chosen result format, `json` when none is given. */
export function lookerResultFormat(value: unknown): LookerResultFormat {
  const format = typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : 'json'
  const known = LOOKER_RESULT_FORMATS.find((candidate) => candidate === format)
  if (!known) {
    throw new Error(`Result format must be one of ${LOOKER_RESULT_FORMATS.join(', ')}`)
  }
  return known
}

/** Request headers for a run: JSON formats accept JSON, text formats accept any type. */
export function lookerRunHeaders(params: { accessToken: string; resultFormat?: string }) {
  return lookerHeaders(
    params,
    JSON_FORMATS.has(lookerResultFormat(params.resultFormat)) ? 'application/json' : '*/*'
  )
}

/** The query string the run endpoints share. */
export function lookerRunQuery(params: LookerRunOptionParams) {
  return {
    limit: lookerInteger(params.limit, 'Limit', { min: 1 }),
    apply_formatting: toBooleanFromInput(params.applyFormatting),
    apply_vis: toBooleanFromInput(params.applyVis),
    cache: toBooleanFromInput(params.cache),
    cache_only: toBooleanFromInput(params.cacheOnly),
    force_production: toBooleanFromInput(params.forceProduction),
    server_table_calcs: toBooleanFromInput(params.serverTableCalcs),
  }
}

/**
 * Reads a run's results: JSON formats come back parsed in `data`, the others as text. Plain `json`
 * is an array of rows, each an object keyed by field name (as Looker's own SDK example reads it),
 * and `json_bi` is a `JsonBi` object whose `rows` holds them.
 *
 * @see https://github.com/looker-open-source/sdk-codegen/blob/main/examples/python/run_look_with_filters.py
 */
export async function readLookerRunResult(
  response: Response,
  format: LookerResultFormat
): Promise<LookerRunResultOutput> {
  const text = await response.text()
  if (!JSON_FORMATS.has(format)) {
    return { format, data: null, text, rowCount: null }
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('Looker returned results that are not JSON')
  }
  const rows = Array.isArray(data) ? data : isRecordLike(data) ? data.rows : undefined
  return { format, data, text: null, rowCount: Array.isArray(rows) ? rows.length : null }
}

export const LOOKER_RUN_RESULT_OUTPUTS = {
  format: { type: 'string', description: 'Result format returned' },
  data: {
    type: 'json',
    description:
      'Parsed results for json (an array of rows keyed by field name) or json_bi (an object with metadata and rows); null for other formats',
    nullable: true,
  },
  text: {
    type: 'string',
    description: 'Results as text for csv, txt, md, html, and sql; null for JSON formats',
    nullable: true,
  },
  rowCount: {
    type: 'number',
    description: 'Number of rows returned, for JSON formats',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>
