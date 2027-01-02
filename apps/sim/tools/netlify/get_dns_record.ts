import type { NetlifyDnsRecordIdParams, NetlifyDnsRecordResponse } from '@/tools/netlify/types'
import {
  DNS_RECORD_PROPERTIES,
  mapDnsRecord,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_DNS_RECORD_ID_PARAM,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_ZONE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyGetDnsRecordTool: ToolConfig<
  NetlifyDnsRecordIdParams,
  NetlifyDnsRecordResponse
> = {
  id: 'netlify_get_dns_record',
  name: 'Netlify Get DNS Record',
  description: 'Get one record in a Netlify DNS zone.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ZONE_ID_PARAM, ...NETLIFY_DNS_RECORD_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(
        `/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}/dns_records/${safeUrlPathSegment(params.dnsRecordId, 'dnsRecordId')}`
      ),
    method: 'GET',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { dnsRecord: mapDnsRecord(data) } }
  },
  outputs: {
    dnsRecord: { type: 'json', description: 'DNS record', properties: DNS_RECORD_PROPERTIES },
  },
}
