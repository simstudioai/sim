import { toArray } from '@sim/utils/object'
import type { NetlifyDnsZonesResponse, NetlifyListDnsZonesParams } from '@/tools/netlify/types'
import {
  DNS_ZONE_PROPERTIES,
  mapDnsZone,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'

export const netlifyListDnsZonesTool: ToolConfig<
  NetlifyListDnsZonesParams,
  NetlifyDnsZonesResponse
> = {
  id: 'netlify_list_dns_zones',
  name: 'Netlify List DNS Zones',
  description: 'List the Netlify DNS zones of one team, or every zone the user can access.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    accountSlug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team slug; when set, lists only that team’s zones',
    },
  },
  request: {
    url: (params) => netlifyUrl('/dns_zones', { account_slug: params.accountSlug?.trim() }),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = toArray(await response.json())
    return { success: true, output: { dnsZones: data.map(mapDnsZone) } }
  },
  outputs: {
    dnsZones: {
      type: 'array',
      description: 'DNS zones',
      items: { type: 'object', properties: DNS_ZONE_PROPERTIES },
    },
  },
}
