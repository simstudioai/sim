import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetCurrentUserParams, LookerUserResponse } from '@/tools/looker/types'
import {
  LOOKER_USER_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerUrl,
  mapLookerUser,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/User/me */
export const lookerGetCurrentUserTool: ToolConfig<LookerGetCurrentUserParams, LookerUserResponse> =
  {
    id: 'looker_get_current_user',
    name: 'Looker Get Current User',
    description: 'Read the Looker user or service account the API key belongs to',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: lookerOAuth,
    params: { ...lookerAuthParams },
    request: {
      ...lookerReadRequest,
      url: (params) => lookerUrl(params.instanceUrl, '/user'),
    },
    transformResponse: async (response) => ({
      success: true,
      output: { user: mapLookerUser(await readLookerRecord(response)) },
    }),
    outputs: {
      user: { type: 'object', description: 'The API user', properties: LOOKER_USER_PROPERTIES },
    },
  }
