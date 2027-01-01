import { toArray } from '@sim/utils/object'
import type { NetlifyDnsRecordsResponse, NetlifyZoneIdParams } from '@/tools/netlify/types'
import {
  DNS_RECORD_PROPERTIES,
  mapDnsRecord,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_ZONE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyListDnsRecordsTool: ToolConfig<NetlifyZoneIdParams, NetlifyDnsRecordsResponse> =
  {
    id: 'netlify_list_dns_records',
    name: 'Netlify List DNS Records',
    description: 'List the records in a Netlify DNS zone.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: NETLIFY_ERROR_EXTRACTOR,
    oauth: NETLIFY_OAUTH,
    params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ZONE_ID_PARAM },
    request: {
      url: (params) =>
        netlifyUrl(`/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}/dns_records`),
      method: 'GET',
      headers: (params) => netlifyHeaders(params.accessToken),
    },
    transformResponse: async (response) => {
      const data = toArray(await response.json())
      return { success: true, output: { dnsRecords: data.map(mapDnsRecord) } }
    },
    outputs: {
      dnsRecords: {
        type: 'array',
        description: 'DNS records',
        items: { type: 'object', properties: DNS_RECORD_PROPERTIES },
      },
    },
  }
