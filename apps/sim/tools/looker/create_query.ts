import { ErrorExtractorId } from '@/tools/error-extractors'
import { lookerQueryBody, lookerQueryDefinitionParams } from '@/tools/looker/query'
import type { LookerCreateQueryParams, LookerQueryResponse } from '@/tools/looker/types'
import {
  LOOKER_QUERY_PROPERTIES,
  lookerAuthParams,
  lookerInteger,
  lookerOAuth,
  lookerUrl,
  lookerWriteRequest,
  mapLookerQuery,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Saves a query definition. Looker queries are immutable and never deleted; an identical query
 * returns the existing one.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/create_query
 */
export const lookerCreateQueryTool: ToolConfig<LookerCreateQueryParams, LookerQueryResponse> = {
  id: 'looker_create_query',
  name: 'Looker Create Query',
  description:
    'Save a query on an Explore and get its ID and share URL, to run later or open in Looker. An identical query returns the existing one',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    ...lookerQueryDefinitionParams,
    queryLimit: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Row limit saved on the query (a whole number of at least 1)',
    },
  },
  request: {
    ...lookerWriteRequest,
    url: (params) => lookerUrl(params.instanceUrl, '/queries'),
    body: (params) =>
      lookerQueryBody(
        params,
        lookerInteger(params.queryLimit, 'Query limit', { min: 1 })?.toString()
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { query: mapLookerQuery(await readLookerRecord(response)) },
  }),
  outputs: {
    query: { type: 'object', description: 'The saved query', properties: LOOKER_QUERY_PROPERTIES },
  },
}
