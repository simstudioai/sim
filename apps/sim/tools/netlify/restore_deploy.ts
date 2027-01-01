import type { NetlifyDeployResponse, NetlifyRestoreDeployParams } from '@/tools/netlify/types'
import {
  DEPLOY_PROPERTIES,
  mapDeploy,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DEPLOY_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_SITE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyRestoreDeployTool: ToolConfig<
  NetlifyRestoreDeployParams,
  NetlifyDeployResponse
> = {
  id: 'netlify_restore_deploy',
  name: 'Netlify Restore Deploy',
  description: 'Publish a previous deploy of a site, making it the live version again.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_SITE_ID_PARAM, ...NETLIFY_DEPLOY_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(
        `/sites/${safeUrlPathSegment(params.siteId, 'siteId')}/deploys/${safeUrlPathSegment(params.deployId, 'deployId')}/restore`
      ),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { deploy: mapDeploy(data) } }
  },
  outputs: {
    deploy: { type: 'json', description: 'Published deploy', properties: DEPLOY_PROPERTIES },
  },
}
