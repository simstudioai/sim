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

export const netlifyUnlockDeployTool: ToolConfig<NetlifyDeployIdParams, NetlifyDeployResponse> = {
  id: 'netlify_unlock_deploy',
  name: 'Netlify Unlock Deploy',
  description: 'Unlock a locked deploy so later deploys can be published again.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(`/deploys/${safeUrlPathSegment(params.deployId, 'deployId')}/unlock`),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deploy: mapDeploy(data) } }
  },
  outputs: {
    deploy: { type: 'json', description: 'Unlocked deploy', properties: DEPLOY_PROPERTIES },
  },
}
