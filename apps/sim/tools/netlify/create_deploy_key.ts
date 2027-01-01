import type { NetlifyAuthParams, NetlifyDeployKeyResponse } from '@/tools/netlify/types'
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

export const netlifyCreateDeployKeyTool: ToolConfig<NetlifyAuthParams, NetlifyDeployKeyResponse> = {
  id: 'netlify_create_deploy_key',
  name: 'Netlify Create Deploy Key',
  description:
    'Create a deploy key. Add its public key to a private Git repository, then link the repository to a site with the key’s ID.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS },
  request: {
    url: () => netlifyUrl('/deploy_keys'),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deployKey: mapDeployKey(data) } }
  },
  outputs: {
    deployKey: {
      type: 'json',
      description: 'Created deploy key',
      properties: DEPLOY_KEY_PROPERTIES,
    },
  },
}
