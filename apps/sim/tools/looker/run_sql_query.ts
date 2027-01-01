import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  LOOKER_RUN_RESULT_OUTPUTS,
  lookerResultFormat,
  lookerRunHeaders,
  readLookerRunResult,
} from '@/tools/looker/results'
import type { LookerRunResultResponse, LookerRunSqlQueryParams } from '@/tools/looker/types'
import {
  lookerAuthParams,
  lookerOAuth,
  lookerSegment,
  lookerUrl,
  lookerWriteRequest,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Runs a saved SQL Runner query. Its SQL goes to the database as written, so it can change data
 * when the connection's database user may.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/run_sql_query
 */
export const lookerRunSqlQueryTool: ToolConfig<LookerRunSqlQueryParams, LookerRunResultResponse> = {
  id: 'looker_run_sql_query',
  name: 'Looker Run SQL Query',
  description:
    'Run a saved SQL Runner query by slug and return its results. The SQL runs as written on the database',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    slug: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'SQL Runner query slug, from Create SQL Query',
    },
    resultFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Result format: json (the default), json_bi, csv, txt (tab-separated), md, html, or sql',
    },
  },
  request: {
    ...lookerWriteRequest,
    headers: lookerRunHeaders,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/sql_queries/${lookerSegment(params.slug, 'Slug')}/run/${lookerResultFormat(params.resultFormat)}`
      ),
  },
  transformResponse: async (response, params) => ({
    success: true,
    output: await readLookerRunResult(response, lookerResultFormat(params?.resultFormat)),
  }),
  outputs: LOOKER_RUN_RESULT_OUTPUTS,
}
