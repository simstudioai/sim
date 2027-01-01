import { toArray } from '@sim/utils/object'
import type { NetlifyAuthParams, NetlifyDeployKeysResponse } from '@/tools/netlify/types'
import {
  DEPLOY_KEY_PROPERTIES,
  mapDeployKey,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'

export const netlifyListDeployKeysTool: ToolConfig<NetlifyAuthParams, NetlifyDeployKeysResponse> = {
  id: 'netlify_list_deploy_keys',
  name: 'Netlify List Deploy Keys',
  description: 'List the deploy keys (SSH public keys Netlify uses to clone private repositories).',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS },
  request: {
    url: () => netlifyUrl('/deploy_keys'),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return { success: true, output: { deployKeys: data.map(mapDeployKey) } }
  },
  outputs: {
    deployKeys: {
      type: 'array',
      description: 'Deploy keys',
      items: { type: 'object', properties: DEPLOY_KEY_PROPERTIES },
    },
  },
}
