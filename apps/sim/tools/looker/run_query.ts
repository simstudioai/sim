import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  LOOKER_RUN_RESULT_OUTPUTS,
  lookerResultFormat,
  lookerRunHeaders,
  lookerRunOptionParams,
  lookerRunQuery,
  readLookerRunResult,
} from '@/tools/looker/results'
import type { LookerRunQueryParams, LookerRunResultResponse } from '@/tools/looker/types'
import {
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/run_query */
export const lookerRunQueryTool: ToolConfig<LookerRunQueryParams, LookerRunResultResponse> = {
  id: 'looker_run_query',
  name: 'Looker Run Query',
  description:
    "Run a saved query by ID, such as one from Create Query or a Look's query, and return its results",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    queryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Query ID, from Create Query or a Look',
    },
    ...lookerRunOptionParams,
  },
  request: {
    ...lookerReadRequest,
    headers: lookerRunHeaders,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/queries/${lookerSegment(params.queryId, 'Query ID')}/run/${lookerResultFormat(params.resultFormat)}`,
        lookerRunQuery(params)
      ),
  },
  transformResponse: async (response, params) => ({
    success: true,
    output: await readLookerRunResult(response, lookerResultFormat(params?.resultFormat)),
  }),
  outputs: LOOKER_RUN_RESULT_OUTPUTS,
}
