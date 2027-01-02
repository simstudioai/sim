import type { NetlifyAccountIdParams, NetlifyAccountResponse } from '@/tools/netlify/types'
import {
  ACCOUNT_PROPERTIES,
  mapAccount,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetAccountTool: ToolConfig<NetlifyAccountIdParams, NetlifyAccountResponse> = {
  id: 'netlify_get_account',
  name: 'Netlify Get Team',
  description: 'Get a Netlify team (account) by its ID.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    accountId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Team (account) ID',
    },
  },
  request: {
    url: (params) => netlifyUrl(`/accounts/${safeUrlPathSegment(params.accountId, 'accountId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { account: mapAccount(data) } }
  },
  outputs: {
    account: { type: 'json', description: 'Team', properties: ACCOUNT_PROPERTIES },
  },
}
