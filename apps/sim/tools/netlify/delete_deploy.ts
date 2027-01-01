import type { NetlifyDeletedResponse, NetlifyDeployIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DEPLOY_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteDeployTool: ToolConfig<NetlifyDeployIdParams, NetlifyDeletedResponse> = {
  id: 'netlify_delete_deploy',
  name: 'Netlify Delete Deploy',
  description: 'Mark a Netlify deploy for deletion.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/deploys/${safeUrlPathSegment(params.deployId, 'deployId')}`),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the deploy was marked for deletion' },
  },
}
