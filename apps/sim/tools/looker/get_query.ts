import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetQueryParams, LookerQueryResponse } from '@/tools/looker/types'
import {
  LOOKER_QUERY_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerQuery,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Query/query */
export const lookerGetQueryTool: ToolConfig<LookerGetQueryParams, LookerQueryResponse> = {
  id: 'looker_get_query',
  name: 'Looker Get Query',
  description:
    'Read the definition of a saved query: its model, Explore, fields, filters, and sorts',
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
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, `/queries/${lookerSegment(params.queryId, 'Query ID')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { query: mapLookerQuery(await readLookerRecord(response)) },
  }),
  outputs: {
    query: { type: 'object', description: 'The query', properties: LOOKER_QUERY_PROPERTIES },
  },
}
