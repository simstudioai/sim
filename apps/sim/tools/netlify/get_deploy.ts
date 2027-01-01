import type { NetlifyDeployIdParams, NetlifyDeployResponse } from '@/tools/netlify/types'
import {
  DEPLOY_PROPERTIES,
  mapDeploy,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DEPLOY_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetDeployTool: ToolConfig<NetlifyDeployIdParams, NetlifyDeployResponse> = {
  id: 'netlify_get_deploy',
  name: 'Netlify Get Deploy',
  description: 'Get a Netlify deploy by its ID, including its state, branch, commit, and URLs.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/deploys/${safeUrlPathSegment(params.deployId, 'deployId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deploy: mapDeploy(data) } }
  },
  outputs: {
    deploy: { type: 'json', description: 'Deploy', properties: DEPLOY_PROPERTIES },
  },
}
