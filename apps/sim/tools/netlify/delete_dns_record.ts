import type { NetlifyDeletedResponse, NetlifyDnsRecordIdParams } from '@/tools/netlify/types'
import {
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

export const netlifyDeleteDnsRecordTool: ToolConfig<
  NetlifyDnsRecordIdParams,
  NetlifyDeletedResponse
> = {
  id: 'netlify_delete_dns_record',
  name: 'Netlify Delete DNS Record',
  description: 'Delete a record from a Netlify DNS zone.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ZONE_ID_PARAM, ...NETLIFY_DNS_RECORD_ID_PARAM },
  request: {
    url: (params) =>
      netlifyUrl(
        `/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}/dns_records/${safeUrlPathSegment(params.dnsRecordId, 'dnsRecordId')}`
      ),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the record was deleted' },
  },
}
