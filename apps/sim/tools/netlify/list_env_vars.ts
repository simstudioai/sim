import { toArray } from '@sim/utils/object'
import type { NetlifyEnvVarsResponse, NetlifyListEnvVarsParams } from '@/tools/netlify/types'
import {
  ENV_VAR_PROPERTIES,
  envSiteQuery,
  mapEnvVar,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ENV_ACCOUNT_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListEnvVarsTool: ToolConfig<NetlifyListEnvVarsParams, NetlifyEnvVarsResponse> =
  {
    id: 'netlify_list_env_vars',
    name: 'Netlify List Environment Variables',
    description:
      'List a team’s environment variables, or only those set on one site, optionally filtered by deploy context or scope.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: {
      ...NETLIFY_AUTH_PARAMS,
      ...NETLIFY_ENV_ACCOUNT_PARAMS,
      contextName: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only return values for this deploy context: all, dev, dev-server, branch-deploy, deploy-preview or production',
      },
      scope: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Only return variables with this scope: builds, functions, runtime or post-processing',
      },
    },
    request: {
      url: (params) =>
        netlifyUrl(`/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env`, {
          ...envSiteQuery(params.siteId),
          context_name: params.contextName?.trim(),
          scope: params.scope?.trim(),
        }),
      method: 'GET',
      headers: (params) => netlifyHeaders(params.accessToken),
    },
    transformResponse: async (response) => {
      const data = toArray(await response.json())
      return { success: true, output: { envVars: data.map(mapEnvVar) } }
    },
    outputs: {
      envVars: {
        type: 'array',
        description: 'Environment variables',
        items: { type: 'object', properties: ENV_VAR_PROPERTIES },
      },
    },
  }
