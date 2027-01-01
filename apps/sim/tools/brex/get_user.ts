import type { BrexGetUserParams, BrexGetUserResponse } from '@/tools/brex/types'
import { BREX_USER_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexUser, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetUserTool: ToolConfig<BrexGetUserParams, BrexGetUserResponse> = {
  id: 'brex_get_user',
  name: 'Brex Get User',
  description: 'Get a Brex user by their ID',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the user to fetch',
    },
  },

  request: {
    url: (params) => `${BREX_API_BASE}/v2/users/${safeUrlPathSegment(params.userId, 'userId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexUser(data) }
  },

  outputs: BREX_USER_OUTPUTS,
}
