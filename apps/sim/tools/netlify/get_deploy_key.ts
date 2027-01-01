import type { NetlifyDeployKeyIdParams, NetlifyDeployKeyResponse } from '@/tools/netlify/types'
import {
  DEPLOY_KEY_PROPERTIES,
  mapDeployKey,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DEPLOY_KEY_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetDeployKeyTool: ToolConfig<
  NetlifyDeployKeyIdParams,
  NetlifyDeployKeyResponse
> = {
  id: 'netlify_get_deploy_key',
  name: 'Netlify Get Deploy Key',
  description: 'Get a deploy key and its public SSH key.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_KEY_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(`/deploy_keys/${safeUrlPathSegment(params.deployKeyId, 'deployKeyId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deployKey: mapDeployKey(data) } }
  },
  outputs: {
    deployKey: { type: 'json', description: 'Deploy key', properties: DEPLOY_KEY_PROPERTIES },
  },
}
