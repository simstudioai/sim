import { toStringOrNull } from '@sim/utils/coerce'
import { toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetLookParams, LookerGetLookResponse } from '@/tools/looker/types'
import {
  LOOKER_LOOK_PROPERTIES,
  LOOKER_QUERY_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerLook,
  mapLookerQuery,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Look/look */
export const lookerGetLookTool: ToolConfig<LookerGetLookParams, LookerGetLookResponse> = {
  id: 'looker_get_look',
  name: 'Looker Get Look',
  description:
    'Read a saved Look and the query it runs: model, Explore, fields, filters, and sorts',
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
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, `/looks/${lookerSegment(params.lookId, 'Look ID')}`),
  },
  transformResponse: async (response) => {
    const look = await readLookerRecord(response)
    const query = toRecordOrNull(look.query)
    return {
      success: true,
      output: {
        look: {
          ...mapLookerLook(look),
          query: query && mapLookerQuery(query),
          url: toStringOrNull(look.url),
        },
      },
    }
  },
  outputs: {
    look: {
      type: 'object',
      description: 'The Look',
      properties: {
        ...LOOKER_LOOK_PROPERTIES,
        query: {
          type: 'object',
          description: 'Query the Look runs',
          nullable: true,
          properties: LOOKER_QUERY_PROPERTIES,
        },
        url: { type: 'string', description: 'URL of the Look', nullable: true },
      },
    },
  },
}
