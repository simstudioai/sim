import { ErrorExtractorId } from '@/tools/error-extractors'
import { lookerQueryBody, lookerQueryDefinitionParams } from '@/tools/looker/query'
import {
  LOOKER_RUN_RESULT_OUTPUTS,
  lookerResultFormat,
  lookerRunHeaders,
  lookerRunOptionParams,
  lookerRunQuery,
  readLookerRunResult,
} from '@/tools/looker/results'
import type { LookerRunInlineQueryParams, LookerRunResultResponse } from '@/tools/looker/types'
import { lookerAuthParams, lookerOAuth, lookerUrl, lookerWriteRequest } from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Runs a query defined in the request against a model's Explore. Looker builds the SQL from the
 * model, so the run only reads data.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/run_inline_query
 */
export const lookerRunInlineQueryTool: ToolConfig<
  LookerRunInlineQueryParams,
  LookerRunResultResponse
> = {
  id: 'looker_run_inline_query',
  name: 'Looker Run Inline Query',
  description:
    "Query a model's Explore with the given fields, filters, and sorts, and return the results",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    ...lookerQueryDefinitionParams,
    ...lookerRunOptionParams,
  },
  request: {
    ...lookerWriteRequest,
    headers: lookerRunHeaders,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/queries/run/${lookerResultFormat(params.resultFormat)}`,
        lookerRunQuery(params)
      ),
    body: (params) => lookerQueryBody(params),
  },
  transformResponse: async (response, params) => ({
    success: true,
    output: await readLookerRunResult(response, lookerResultFormat(params?.resultFormat)),
  }),
  outputs: LOOKER_RUN_RESULT_OUTPUTS,
}
