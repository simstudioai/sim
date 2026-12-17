import { isReadRequest } from '@/lib/core/utils/http-methods'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import type { RequestParams, RequestResponse } from '@/tools/http/types'
import {
  getCredentialHeaderNames,
  getDefaultHeaders,
  processUrl,
  toHttpToolResponse,
} from '@/tools/http/utils'
import { transformTable } from '@/tools/shared/table'
import type { TableRow, ToolConfig } from '@/tools/types'

const MAX_HTTP_RESPONSE_BODY_BYTES = 10 * 1024 * 1024
const FORM_URLENCODED = 'application/x-www-form-urlencoded'

const FORM_DATA_SHAPE_ERROR =
  'formData must be an object of field names and values. To send a form that is already encoded, put it in body and set the Content-Type header to application/x-www-form-urlencoded.'

/**
 * The `formData` fields to send, or undefined when none were given: an object, JSON text of one, or
 * table rows. Blank text, an empty object or list, and table rows with no key (a blank row of the
 * table editor) mean none; anything else that holds no fields is refused, so an agent's form is
 * never dropped without a word.
 */
function getFormFields(params: RequestParams): Record<string, unknown> | undefined {
  let formData: unknown = params.formData
  if (typeof formData === 'string') {
    if (!formData.trim()) return undefined
    try {
      formData = JSON.parse(formData)
    } catch {
      throw new Error(FORM_DATA_SHAPE_ERROR)
    }
  }
  if (formData === undefined || formData === null) return undefined
  if (typeof formData !== 'object') throw new Error(FORM_DATA_SHAPE_ERROR)
  const fields = transformTable(formData as TableRow[] | Record<string, unknown>)
  if (Object.keys(fields).length > 0) return fields
  if (
    Array.isArray(formData) &&
    formData.some((row) => !row || typeof row !== 'object' || !('cells' in row))
  ) {
    throw new Error(FORM_DATA_SHAPE_ERROR)
  }
  return undefined
}

/** The Content-Type the caller set, in any letter case and without parameters such as charset. */
function mediaType(headers: Record<string, unknown>): string | undefined {
  const name = Object.keys(headers).find((key) => key.toLowerCase() === 'content-type')
  return name ? String(headers[name]).split(';')[0].trim().toLowerCase() : undefined
}

/** URL-encodes fields, skipping null and undefined and sending objects and arrays as JSON. */
function encodeFormFields(fields: Record<string, unknown>): string {
  const encoded = new URLSearchParams()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    encoded.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
  }
  return encoded.toString()
}

export const requestTool: ToolConfig<RequestParams, RequestResponse> = {
  id: 'http_request',
  name: 'HTTP Request',
  description:
    'Make HTTP requests with comprehensive support for methods, headers, query parameters, path parameters, and form data. Features configurable timeout and status validation for robust API interactions.',
  version: '1.0.0',
  effect: 'write',

  params: {
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The URL to send the request to',
    },
    method: {
      type: 'string',
      default: 'GET',
      visibility: 'user-or-llm',
      description: 'HTTP method (GET, POST, PUT, PATCH, DELETE)',
    },
    headers: {
      type: 'object',
      visibility: 'user-or-llm',
      description: 'HTTP headers to include',
    },
    body: {
      type: 'object',
      visibility: 'user-or-llm',
      description: 'Request body (for POST, PUT, PATCH)',
    },
    params: {
      type: 'object',
      visibility: 'user-or-llm',
      description: 'URL query parameters to append',
    },
    pathParams: {
      type: 'object',
      visibility: 'user-or-llm',
      description: 'URL path parameters to replace (e.g., :id in /users/:id)',
    },
    formData: {
      type: 'object',
      visibility: 'user-or-llm',
      description:
        'Form fields to send URL-encoded (application/x-www-form-urlencoded) in place of body, as key-value pairs. Sets the Content-Type header. Values are sent as text, objects and arrays as JSON. Cannot upload files.',
    },
    proxyUrl: {
      type: 'string',
      visibility: 'user-only',
      description: 'Route the request through an http:// proxy (e.g. http://user:pass@host:port).',
    },
    timeout: {
      type: 'number',
      visibility: 'user-only',
      description: 'Request timeout in milliseconds (default: 300000 = 5 minutes)',
    },
    retries: {
      type: 'number',
      visibility: 'hidden',
      description:
        'Times to resend the request (default: 0, max: 10), only after a timeout, a connection reset, a 429 or a 5xx response, and only for GET, HEAD, PUT and DELETE unless retryNonIdempotent is true. A host that does not resolve or refuses the connection, and any other 4xx, fail at once.',
    },
    retryDelayMs: {
      type: 'number',
      visibility: 'hidden',
      description:
        'Wait before the first retry in milliseconds (default: 500); it doubles each retry, with jitter, up to retryMaxDelayMs.',
    },
    retryMaxDelayMs: {
      type: 'number',
      visibility: 'hidden',
      description:
        'Longest wait between retries in milliseconds (default: 30000). A Retry-After header asking for longer ends the retries.',
    },
    retryNonIdempotent: {
      type: 'boolean',
      visibility: 'hidden',
      description:
        'Also retry POST, PATCH and other non-idempotent methods (may create duplicate requests).',
    },
    redirectPolicyVersion: {
      type: 'string',
      visibility: 'hidden',
      description: 'Persisted redirect-policy compatibility version.',
    },
    sendCredentialsOnCrossOriginRedirect: {
      type: 'boolean',
      visibility: 'user-only',
      description:
        'Send credential-bearing headers when a redirect targets a different origin. Enabled by default for compatibility.',
    },
  },

  readsWhen: (params) => {
    const method: unknown = params.method || 'GET'
    if (typeof method !== 'string') return false
    try {
      return isReadRequest(method, Object.keys(transformTable(params.headers || null)))
    } catch {
      return false
    }
  },

  timeoutParamIsDeadline: true,

  request: {
    allowSameOrigin: true,
    url: (params: RequestParams) => {
      return processUrl(params.url, params.pathParams, params.params)
    },

    method: (params: RequestParams) => {
      // Always return the user's intended method - executeTool handles proxy routing
      return params.method || 'GET'
    },

    headers: (params: RequestParams) => {
      const headers = transformTable(params.headers || null)
      const processedUrl = processUrl(params.url, params.pathParams, params.params)
      const allHeaders = getDefaultHeaders(headers, processedUrl)

      if (getFormFields(params)) {
        for (const name of Object.keys(allHeaders)) {
          if (name.toLowerCase() === 'content-type') delete allHeaders[name]
        }
        allHeaders['Content-Type'] = FORM_URLENCODED
        return allHeaders
      }
      if (params.body && !mediaType(allHeaders)) {
        allHeaders['Content-Type'] = 'application/json'
      }

      return allHeaders
    },

    body: ((params: RequestParams) => {
      const formFields = getFormFields(params)
      if (formFields) return encodeFormFields(formFields)

      if (params.body) {
        if (mediaType(transformTable(params.headers || null)) === FORM_URLENCODED) {
          // JSON text of an object and table rows become fields; any other object or array is encoded
          // by its own keys, as before; text already encoded is sent as is.
          const fields = transformTable(
            params.body as TableRow[] | Record<string, unknown> | string
          )
          if (Object.keys(fields).length > 0) return encodeFormFields(fields)
          if (typeof params.body === 'object') {
            return encodeFormFields(params.body as Record<string, unknown>)
          }
        }

        return params.body as Record<string, any>
      }

      return undefined
    }) as (params: RequestParams) => Record<string, any> | string | undefined,

    retry: {
      enabled: true,
      maxRetries: 0,
      initialDelayMs: 500,
      maxDelayMs: 30000,
      retryIdempotentOnly: true,
    },
    redirectPolicy: (params: RequestParams) => {
      return {
        mode: params.redirectPolicyVersion === 'standard-v1' ? 'standard' : 'legacy',
        sendCredentialsOnCrossOriginRedirect: params.sendCredentialsOnCrossOriginRedirect !== false,
        sensitiveHeaders: getCredentialHeaderNames(params.headers),
      }
    },
  },

  transformResponse: async (response: Response) => {
    const contentType = response.headers.get('content-type') || ''

    const responseText = await readResponseTextWithLimit(response, {
      maxBytes: MAX_HTTP_RESPONSE_BODY_BYTES,
      label: 'HTTP Request response body',
      allowNoBodyFallback: true,
    })
    const data = contentType.includes('application/json') ? JSON.parse(responseText) : responseText

    return toHttpToolResponse(response, data)
  },

  outputs: {
    data: {
      type: 'json',
      description: 'Response data from the HTTP request (JSON object, text, or other format)',
    },
    status: {
      type: 'number',
      description: 'HTTP status code of the response (e.g., 200, 404, 500)',
    },
    headers: {
      type: 'object',
      description: 'Response headers as key-value pairs',
      properties: {
        'content-type': {
          type: 'string',
          description: 'Content type of the response',
          optional: true,
        },
        'content-length': { type: 'string', description: 'Content length', optional: true },
      },
    },
  },
}
