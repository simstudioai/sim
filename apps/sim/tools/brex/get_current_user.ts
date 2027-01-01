import type { BrexApiKeyParams, BrexGetUserResponse } from '@/tools/brex/types'
import { BREX_USER_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexUser, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const brexGetCurrentUserTool: ToolConfig<BrexApiKeyParams, BrexGetUserResponse> = {
  id: 'brex_get_current_user',
  name: 'Brex Get Current User',
  description: 'Get the Brex user associated with the API token',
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
  },

  request: {
    url: `${BREX_API_BASE}/v2/users/me`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexUser(data) }
  },

  outputs: BREX_USER_OUTPUTS,
}
