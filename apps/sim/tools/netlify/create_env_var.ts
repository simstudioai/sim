import { toBooleanFromInput } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import type { NetlifyCreateEnvVarParams, NetlifyEnvVarResponse } from '@/tools/netlify/types'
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

export const netlifyCreateEnvVarTool: ToolConfig<NetlifyCreateEnvVarParams, NetlifyEnvVarResponse> =
  {
    id: 'netlify_create_env_var',
    name: 'Netlify Create Environment Variable',
    description:
      'Create an environment variable for a team, or for one site, with a value for each deploy context.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: {
      ...NETLIFY_AUTH_PARAMS,
      ...NETLIFY_ENV_ACCOUNT_PARAMS,
      ...NETLIFY_ENV_KEY_PARAM,
      ...NETLIFY_ENV_VALUE_PARAMS,
    },
    request: {
      url: (params) =>
        netlifyUrl(
          `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env`,
          envSiteQuery(params.siteId)
        ),
      method: 'POST',
      headers: (params) => netlifyHeaders(params.accessToken, true),
      body: (params) => {
        const values = buildEnvVarValues(params)
        if (!values) throw new Error('Set a value, or values, for the environment variable')
        const scopes = buildEnvVarScopes(params.scopes)
        const isSecret = toBooleanFromInput(params.isSecret)
        return [
          {
            key: params.key.trim(),
            values,
            ...(scopes ? { scopes } : {}),
            ...(isSecret !== undefined ? { is_secret: isSecret } : {}),
          },
        ]
      },
    },
    transformResponse: async (response) => {
      const [created] = toArray(await response.json())
      return { success: true, output: { envVar: mapEnvVar(created) } }
    },
    outputs: {
      envVar: {
        type: 'json',
        description: 'Created environment variable',
        properties: ENV_VAR_PROPERTIES,
      },
    },
  }
