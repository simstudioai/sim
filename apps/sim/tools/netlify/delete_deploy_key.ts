import type { NetlifyDeletedResponse, NetlifyDeployKeyIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DEPLOY_KEY_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteDeployKeyTool: ToolConfig<
  NetlifyDeployKeyIdParams,
  NetlifyDeletedResponse
> = {
  id: 'netlify_delete_deploy_key',
  name: 'Netlify Delete Deploy Key',
  description: 'Delete a deploy key.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_DEPLOY_KEY_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(`/deploy_keys/${safeUrlPathSegment(params.deployKeyId, 'deployKeyId')}`),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the deploy key was deleted' },
  },
}
