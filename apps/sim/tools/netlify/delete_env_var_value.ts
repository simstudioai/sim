import type { NetlifyDeletedResponse, NetlifyDeleteEnvVarValueParams } from '@/tools/netlify/types'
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

export const netlifyDeleteEnvVarValueTool: ToolConfig<
  NetlifyDeleteEnvVarValueParams,
  NetlifyDeletedResponse
> = {
  id: 'netlify_delete_env_var_value',
  name: 'Netlify Delete Environment Variable Value',
  description: 'Delete one value of an environment variable, such as its value for one context.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_ENV_ACCOUNT_PARAMS,
    ...NETLIFY_ENV_KEY_PARAM,
    valueId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the value to delete, from the variable’s values',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(
        `/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}/env/${safeUrlPathSegment(params.key, 'key')}/value/${safeUrlPathSegment(params.valueId, 'valueId')}`,
        envSiteQuery(params.siteId)
      ),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the value was deleted' },
  },
}
