import { ErrorExtractorId } from '@/tools/error-extractors'
import { SPLUNK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import {
  SEARCH_RESULTS_OUTPUT_FIELDS,
  type SplunkRunSearchParams,
  type SplunkSearchResultsResponse,
} from '@/tools/splunk/types'
import {
  buildSplunkFormBody,
  buildSplunkFormHeaders,
  buildSplunkUrl,
  mapSearchResultsPayload,
  normalizeSearchQuery,
  SPLUNK_CONNECTION_PARAMS,
} from '@/tools/splunk/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Runs SPL with `exec_mode=oneshot`, the documented synchronous mode in which
 * `POST search/jobs` returns the results directly instead of a search ID.
 *
 * `max_count` is deliberately left to Splunk's own default. The endpoint
 * documents it as "the number of events that can be accessible in any given
 * status bucket. Also, in transforming mode, the maximum number of results to
 * store" — so for a transforming search (`| stats`, `| timechart`) it caps the
 * stored result set, and imposing a house default here would silently truncate
 * those searches with no error and no message.
 */
export const runSearchTool: ToolConfig<SplunkRunSearchParams, SplunkSearchResultsResponse> = {
  id: 'splunk_run_search',
  name: 'Splunk Run Search',
  description:
    'Run an SPL search synchronously and return its results in a single call (oneshot mode). A oneshot search buffers the whole result set in one response with no paging, so use it for short searches; for anything large use Create Search Job with Get Search Results, which defaults to 100 rows and pages with offset.',
  version: '1.0.0',
  effect: 'write',
  oauth: SPLUNK_CREDENTIAL_OAUTH,

  params: {
    ...SPLUNK_CONNECTION_PARAMS,
    search: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'SPL search string (e.g. index=main error | stats count by host). The leading "search" command is added automatically when omitted.',
    },
    earliestTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Earliest (inclusive) time bound — relative (e.g. -24h, -7d@d) or absolute epoch/formatted time',
    },
    latestTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Latest (exclusive) time bound — relative (e.g. now) or absolute time',
    },
    adhocSearchLevel: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Search mode: verbose, fast, or smart. Defaults to fast.',
    },
    autoCancel: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Cancel the search after this many seconds of inactivity (e.g. 60). 0 never auto-cancels.',
    },
    maxCount: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Number of events accessible in any given status bucket, and in transforming mode the maximum number of results to store. Defaults to 10000.',
    },
  },

  request: {
    url: (params) => buildSplunkUrl(params, '/search/jobs'),
    method: 'POST',
    headers: (params) => buildSplunkFormHeaders(params),
    body: (params) =>
      buildSplunkFormBody({
        search: normalizeSearchQuery(params.search),
        exec_mode: 'oneshot',
        output_mode: 'json',
        earliest_time: params.earliestTime,
        latest_time: params.latestTime,
        adhoc_search_level: params.adhocSearchLevel,
        auto_cancel: params.autoCancel,
        max_count: params.maxCount,
      }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return { success: true, output: mapSearchResultsPayload(data) }
  },

  errorExtractor: ErrorExtractorId.SPLUNK_ERRORS,

  outputs: SEARCH_RESULTS_OUTPUT_FIELDS,
}
