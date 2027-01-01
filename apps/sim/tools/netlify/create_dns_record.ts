import type { NetlifyCreateDnsRecordParams, NetlifyDnsRecordResponse } from '@/tools/netlify/types'
import {
  DNS_RECORD_PROPERTIES,
  mapDnsRecord,
  NETLIFY_AUTH_PARAMS,
  NETLIFY_ERROR_EXTRACTOR,
  NETLIFY_OAUTH,
  NETLIFY_ZONE_ID_PARAM,
  netlifyHeaders,
  netlifyUrl,
  optionalInteger,
} from '@/tools/netlify/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const netlifyCreateDnsRecordTool: ToolConfig<
  NetlifyCreateDnsRecordParams,
  NetlifyDnsRecordResponse
> = {
  id: 'netlify_create_dns_record',
  name: 'Netlify Create DNS Record',
  description: 'Add a record, such as A, CNAME, MX or TXT, to a Netlify DNS zone.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: NETLIFY_ERROR_EXTRACTOR,
  oauth: NETLIFY_OAUTH,
  params: {
    ...NETLIFY_AUTH_PARAMS,
    ...NETLIFY_ZONE_ID_PARAM,
    type: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record type: A, AAAA, CAA, CNAME, MX, NS, SPF, SRV or TXT',
    },
    hostname: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hostname, such as www.example.com',
    },
    value: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record value, such as an IP address or target hostname',
    },
    ttl: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Time to live in seconds',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Priority, for MX and SRV records',
    },
    weight: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Weight, for SRV records',
    },
    port: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Port, for SRV records',
    },
    flag: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Flag, for CAA records',
    },
    tag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tag, for CAA records, such as issue',
    },
  },
  request: {
    url: (params) =>
      netlifyUrl(`/dns_zones/${safeUrlPathSegment(params.zoneId, 'zoneId')}/dns_records`),
    method: 'POST',
    headers: (params) => netlifyHeaders(params.accessToken, true),
    body: (params) => {
      const body: Record<string, unknown> = {
        type: params.type.trim().toUpperCase(),
        hostname: params.hostname.trim(),
        value: params.value.trim(),
      }
      const numbers = {
        ttl: optionalInteger(params.ttl, 'ttl', 0),
        priority: optionalInteger(params.priority, 'priority', 0),
        weight: optionalInteger(params.weight, 'weight', 0),
        port: optionalInteger(params.port, 'port', 0, 65535),
        flag: optionalInteger(params.flag, 'flag', 0, 255),
      }
      for (const [name, value] of Object.entries(numbers)) {
        if (value !== undefined) body[name] = value
      }
      if (params.tag?.trim()) body.tag = params.tag.trim()
      return body
    },
  },
  transformResponse: async (response) => {
    const data: unknown = await response.json()
    return { success: true, output: { dnsRecord: mapDnsRecord(data) } }
  },
  outputs: {
    dnsRecord: {
      type: 'json',
      description: 'Created DNS record',
      properties: DNS_RECORD_PROPERTIES,
    },
  },
}
