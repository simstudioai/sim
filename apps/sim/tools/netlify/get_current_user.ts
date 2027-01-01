import type { NetlifyAuthParams, NetlifyUserResponse } from '@/tools/netlify/types'
import {
  mapUser,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
  USER_PROPERTIES,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'

export const netlifyGetCurrentUserTool: ToolConfig<NetlifyAuthParams, NetlifyUserResponse> = {
  id: 'netlify_get_current_user',
  name: 'Netlify Get Current User',
  description: 'Get the Netlify user the personal access token belongs to.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS },
  request: {
    url: () => netlifyUrl('/user'),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { user: mapUser(data) } }
  },
  outputs: {
    user: { type: 'json', description: 'Current user', properties: USER_PROPERTIES },
  },
}
