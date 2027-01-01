import { toArray } from '@sim/utils/object'
import type { NetlifyAccountsResponse, NetlifyAuthParams } from '@/tools/netlify/types'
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

export const netlifyListAccountsTool: ToolConfig<NetlifyAuthParams, NetlifyAccountsResponse> = {
  id: 'netlify_list_accounts',
  name: 'Netlify List Teams',
  description: 'List the Netlify teams (accounts) the current user belongs to.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS },
  request: {
    url: () => netlifyUrl('/accounts'),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return { success: true, output: { accounts: data.map(mapAccount) } }
  },
  outputs: {
    accounts: {
      type: 'array',
      description: 'Teams',
      items: { type: 'object', properties: ACCOUNT_PROPERTIES },
    },
  },
}
