import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  LOOKER_RUN_RESULT_OUTPUTS,
  lookerResultFormat,
  lookerRunHeaders,
  lookerRunOptionParams,
  lookerRunQuery,
  readLookerRunResult,
} from '@/tools/looker/results'
import type { LookerRunLookParams, LookerRunResultResponse } from '@/tools/looker/types'
import {
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Look/run_look */
export const lookerRunLookTool: ToolConfig<LookerRunLookParams, LookerRunResultResponse> = {
  id: 'looker_run_look',
  name: 'Looker Run Look',
  description: "Run a saved Look's query and return its results as JSON rows or text",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    lookId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Look ID, from Search Looks or the Look URL',
    },
    ...lookerRunOptionParams,
  },
  request: {
    ...lookerReadRequest,
    headers: lookerRunHeaders,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/looks/${lookerSegment(params.lookId, 'Look ID')}/run/${lookerResultFormat(params.resultFormat)}`,
        lookerRunQuery(params)
      ),
  },
  transformResponse: async (response, params) => ({
    success: true,
    output: await readLookerRunResult(response, lookerResultFormat(params?.resultFormat)),
  }),
  outputs: LOOKER_RUN_RESULT_OUTPUTS,
}
