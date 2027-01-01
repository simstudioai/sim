import type { NetlifyDeletedResponse, NetlifyZoneIdParams } from '@/tools/netlify/types'
import {
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_ZONE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyDeleteDnsZoneTool: ToolConfig<NetlifyZoneIdParams, NetlifyDeletedResponse> = {
  id: 'netlify_delete_dns_zone',
  name: 'Netlify Delete DNS Zone',
  description: 'Delete a Netlify DNS zone and its records.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: { ...NETLIFY_AUTH_PARAMS, ...NETLIFY_ZONE_ID_PARAM },
  request: {
    url: (params) => netlifyUrl(`/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}`),
    method: 'DELETE',
    headers: (params) => netlifyHeaders(params.accessToken),
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the zone was deleted' },
  },
}
