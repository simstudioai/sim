import { toBooleanFromInput } from '@sim/utils/coerce'
import type { NetlifyEnvVarResponse, NetlifyUpdateEnvVarParams } from '@/tools/netlify/types'
import {
  buildEnvVarScopes,
  buildEnvVarValues,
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

export const netlifyUpdateEnvVarTool: ToolConfig<NetlifyUpdateEnvVarParams, NetlifyEnvVarResponse> =
  {
    id: 'netlify_update_env_var',
    name: 'Netlify Update Environment Variable',
    description:
      'Replace an environment variable: all of its existing values are replaced by the values you give, and it can be renamed.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: {
      ...NETLIFY_AUTH_PARAMS,
      ...NETLIFY_ENV_ACCOUNT_PARAMS,
      ...NETLIFY_ENV_KEY_PARAM,
      newKey: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'New name for the variable; omit to keep the current name',
      },
      ...NETLIFY_ENV_VALUE_PARAMS,
    },
    request: {
      url: (params) =>
        netlifyUrl(
          `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env/${safeUrlPathSegment(params.key, 'key')}`,
          envSiteQuery(params.siteId)
        ),
      method: 'PUT',
      headers: (params) => netlifyHeaders(params.accessToken, true),
      body: (params) => {
        const values = buildEnvVarValues(params)
        if (!values) throw new Error('Set a value, or values, for the environment variable')
        const scopes = buildEnvVarScopes(params.scopes)
        const isSecret = toBooleanFromInput(params.isSecret)
        return {
          key: params.newKey?.trim() || params.key.trim(),
          values,
          ...(scopes ? { scopes } : {}),
          ...(isSecret !== undefined ? { is_secret: isSecret } : {}),
        }
      },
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
