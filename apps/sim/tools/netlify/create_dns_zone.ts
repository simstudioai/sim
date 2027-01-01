import type { NetlifyCreateDnsZoneParams, NetlifyDnsZoneResponse } from '@/tools/netlify/types'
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

export const netlifyCreateDnsZoneTool: ToolConfig<
  NetlifyCreateDnsZoneParams,
  NetlifyDnsZoneResponse
> = {
  id: 'netlify_create_dns_zone',
  name: 'Netlify Create DNS Zone',
  description:
    'Create a Netlify DNS zone for a domain. Point the domain at the returned name servers to use it.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Domain name of the zone, such as example.com',
    },
    accountSlug: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team slug to create the zone in',
    },
    siteId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Site ID to associate with the zone',
    },
  },
  request: {
    url: () => netlifyUrl('/dns_zones'),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => ({
      name: params.name.trim(),
      ...(params.accountSlug?.trim() ? { account_slug: params.accountSlug.trim() } : {}),
      ...(params.siteId?.trim() ? { site_id: params.siteId.trim() } : {}),
    }),
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { dnsZone: mapDnsZone(data) } }
  },
  outputs: {
    dnsZone: { type: 'json', description: 'Created DNS zone', properties: DNS_ZONE_PROPERTIES },
  },
}
