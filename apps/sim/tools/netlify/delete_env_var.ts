import type { NetlifyDeletedResponse, NetlifyEnvVarKeyParams } from '@/tools/netlify/types'
import {
  envSiteQuery,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ENV_ACCOUNT_PARAMS,
  NETLIFY_ENV_KEY_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteEnvVarTool: ToolConfig<NetlifyEnvVarKeyParams, NetlifyDeletedResponse> = {
  id: 'netlify_delete_env_var',
  name: 'Netlify Delete Environment Variable',
  description: 'Delete an environment variable and all of its values.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ENV_ACCOUNT_PARAMS, ...NETLIFY_ENV_KEY_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(
        `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env/${safeUrlPathSegment(params.key, 'key')}`,
        envSiteQuery(params.siteId)
      ),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the variable was deleted' },
  },
}
