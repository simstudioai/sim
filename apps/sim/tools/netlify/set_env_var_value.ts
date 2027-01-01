import type { NetlifyEnvVarResponse, NetlifySetEnvVarValueParams } from '@/tools/netlify/types'
import {
  buildEnvVarValue,
  ENV_VAR_PROPERTIES,
  envSiteQuery,
  mapEnvVar,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ENV_ACCOUNT_PARAMS,
  NETLIFY_ENV_KEY_PARAM,
  NETLIFY_ENV_VALUE_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifySetEnvVarValueTool: ToolConfig<
  NetlifySetEnvVarValueParams,
  NetlifyEnvVarResponse
> = {
  id: 'netlify_set_env_var_value',
  name: 'Netlify Set Environment Variable Value',
  description:
    'Set the value of an existing environment variable for one deploy context, leaving its other values as they are.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_ENV_ACCOUNT_PARAMS,
    ...NETLIFY_ENV_KEY_PARAM,
    value: { ...NETLIFY_ENV_VALUE_PARAMS.value, required: true, description: 'Value to set' },
    context: NETLIFY_ENV_VALUE_PARAMS.context,
    contextParameter: NETLIFY_ENV_VALUE_PARAMS.contextParameter,
  },
  request: {
    url: (params) =>
      netlifyUrl(
        `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env/${safeUrlPathSegment(params.key, 'key')}`,
        envSiteQuery(params.siteId)
      ),
    method: 'PATCH',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => buildEnvVarValue(params.value, params.context, params.contextParameter),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { envVar: mapEnvVar(data) } }
  },
  outputs: {
    envVar: {
      type: 'json',
      description: 'Updated environment variable',
      properties: ENV_VAR_PROPERTIES,
    },
  },
}
