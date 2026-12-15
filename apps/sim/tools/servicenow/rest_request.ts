import { isReadRequest } from '@/lib/core/utils/http-methods'
import { authParams, SERVICENOW_TOOL_BASE } from '@/tools/servicenow/params'
import type {
  ServiceNowRestRequestParams,
  ServiceNowRestRequestResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  checkInstanceApiPath,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  readListPaging,
} from '@/tools/servicenow/utils'
import { parseJsonParam } from '@/tools/shared/json-param'
import type { HttpMethod, ToolConfig } from '@/tools/types'

/** Whether `parseJsonParam` would find a body, without parsing it a second time. */
function hasJsonBody(body: unknown): boolean {
  return typeof body === 'string' ? body.trim() !== '' : body != null
}

/** Methods a REST or batch request can use. */
export const REST_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

/** Headers the connection supplies, or that could steer the request somewhere else. */
const RESERVED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'x-sn-apikey',
  'x-usertoken',
])

/** The caller's extra headers, refusing any the connection owns. */
export function restRequestHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, headerValue] of Object.entries(parseJsonObjectParam(value, 'headers') ?? {})) {
    if (RESERVED_HEADERS.has(name.trim().toLowerCase())) {
      throw new Error(`The ${name} header is set by the ServiceNow connection and cannot be sent`)
    }
    headers[name.trim()] = String(headerValue)
  }
  return headers
}

/** The default headers with the caller's laid over them, whatever the case of their names. */
export function withRestHeaders(
  defaults: Record<string, string>,
  extra: Record<string, string>
): Record<string, string> {
  const given = new Set(Object.keys(extra).map((name) => name.toLowerCase()))
  return {
    ...Object.fromEntries(
      Object.entries(defaults).filter(([name]) => !given.has(name.toLowerCase()))
    ),
    ...extra,
  }
}

function methodOf(params: Pick<ServiceNowRestRequestParams, 'method'>): HttpMethod {
  const method = String(params.method || 'GET').toUpperCase()
  if (!REST_METHODS.has(method)) throw new Error('method must be GET, POST, PUT, PATCH or DELETE')
  return method as HttpMethod
}

export const restRequestTool: ToolConfig<
  ServiceNowRestRequestParams,
  ServiceNowRestRequestResponse
> = {
  id: 'servicenow_rest_request',
  name: 'ServiceNow REST Request',
  description:
    "Call any REST endpoint on the connected ServiceNow instance with the connection's credentials: a Table, CMDB or other built-in API, a scripted REST API, or a Workflow Studio REST trigger. The path must start with /api/.",
  version: '1.0.0',
  effect: 'write',
  ...SERVICENOW_TOOL_BASE,

  params: {
    ...authParams,
    method: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'HTTP method: GET (default), POST, PUT, PATCH or DELETE.',
    },
    path: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Path on the instance, starting with /api/ (e.g., /api/now/table/incident or /api/x_acme/my_api/run). It may include a query string.',
    },
    query: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Query parameters as a JSON object of names to values (e.g., {"sysparm_limit": "10"}), added to any already in the path.',
    },
    body: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON request body, for POST, PUT and PATCH.',
    },
    headers: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra request headers as a JSON object. Authorization and other credential headers come from the connection and cannot be set here.',
    },
  },

  readsWhen: (params) => {
    try {
      return isReadRequest(methodOf(params), Object.keys(restRequestHeaders(params.headers)))
    } catch {
      return false
    }
  },

  request: {
    url: (params) => {
      const url = new URL(
        `${normalizeInstanceUrl(params.instanceUrl)}${checkInstanceApiPath(params.path)}`
      )
      for (const [name, value] of Object.entries(
        parseJsonObjectParam(params.query, 'query') ?? {}
      )) {
        if (value !== undefined && value !== null) url.searchParams.append(name, String(value))
      }
      return url.toString()
    },
    method: (params) => methodOf(params),
    headers: (params) =>
      withRestHeaders(
        buildServiceNowHeaders(params, { json: hasJsonBody(params.body) }),
        restRequestHeaders(params.headers)
      ),
    body: (params) => {
      const body = parseJsonParam(params.body, 'body')
      if (body !== undefined && methodOf(params) === 'GET') {
        throw new Error('A GET request cannot have a body')
      }
      return body as Record<string, unknown> | undefined
    },
  },

  transformResponse: async (response: Response) => {
    const text = await response.text()
    let data: unknown = text || null
    if (text && (response.headers.get('content-type') ?? '').includes('json')) {
      try {
        data = JSON.parse(text)
      } catch {
        // A scripted API can label a non-JSON body as JSON; the text is still the answer.
      }
    }
    return {
      success: true,
      output: { status: response.status, data, ...readListPaging(response) },
    }
  },

  outputs: {
    status: { type: 'number', description: 'HTTP status code of the response' },
    data: {
      type: 'json',
      description:
        'Response body: parsed JSON for a JSON response (ServiceNow APIs usually wrap it in `result`), otherwise the text; null when empty.',
      nullable: true,
    },
    totalCount: {
      type: 'number',
      description: 'X-Total-Count header, sent by list endpoints; null otherwise',
      nullable: true,
    },
    nextOffset: {
      type: 'number',
      description:
        'Offset of the next page from the Link header; null on the last page or when absent',
      nullable: true,
    },
  },
}
