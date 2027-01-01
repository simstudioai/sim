import type { NetlifyDnsZoneResponse, NetlifyZoneIdParams } from '@/tools/netlify/types'
import {
  DNS_ZONE_PROPERTIES,
  mapDnsZone,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_ZONE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetDnsZoneTool: ToolConfig<NetlifyZoneIdParams, NetlifyDnsZoneResponse> = {
  id: 'netlify_get_dns_zone',
  name: 'Netlify Get DNS Zone',
  description: 'Get a Netlify DNS zone, including its name servers and records.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ZONE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}`),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { dnsZone: mapDnsZone(data) } }
  },
  outputs: {
    dnsZone: { type: 'json', description: 'DNS zone', properties: DNS_ZONE_PROPERTIES },
  },
}
