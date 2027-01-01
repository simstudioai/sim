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

export const netlifyCancelDeployTool: ToolConfig<NetlifyDeployIdParams, NetlifyDeployResponse> = {
  id: 'netlify_cancel_deploy',
  name: 'Netlify Cancel Deploy',
  description: 'Cancel a Netlify deploy that is still building or processing.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(`/deploys/${safeUrlPathSegment(params.deployId, 'deployId')}/cancel`),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deploy: mapDeploy(data) } }
  },
  outputs: {
    deploy: { type: 'json', description: 'Canceled deploy', properties: DEPLOY_PROPERTIES },
  },
}
