import type { NetlifyEnvVarKeyParams, NetlifyEnvVarResponse } from '@/tools/netlify/types'
import {
  ENV_VAR_PROPERTIES,
  envSiteQuery,
  mapEnvVar,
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

export const netlifyGetEnvVarTool: ToolConfig<NetlifyEnvVarKeyParams, NetlifyEnvVarResponse> = {
  id: 'netlify_get_env_var',
  name: 'Netlify Get Environment Variable',
  description: 'Get one environment variable and its values by deploy context.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ENV_ACCOUNT_PARAMS, ...NETLIFY_ENV_KEY_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(
        `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env/${safeUrlPathSegment(params.key, 'key')}`,
        envSiteQuery(params.siteId)
      ),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { envVar: mapEnvVar(data) } }
  },
  outputs: {
    envVar: { type: 'json', description: 'Environment variable', properties: ENV_VAR_PROPERTIES },
  },
}
