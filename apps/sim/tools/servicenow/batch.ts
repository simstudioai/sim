import { toNumberOrNull } from '@sim/utils/coerce'
import { isReadRequest } from '@/lib/core/utils/http-methods'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { authParams } from '@/tools/servicenow/params'
import { REST_METHODS, restRequestHeaders, withRestHeaders } from '@/tools/servicenow/rest_request'
import type { ServiceNowBatchParams, ServiceNowBatchResponse } from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  checkInstanceApiPath,
  isRecord,
  normalizeInstanceUrl,
  parseJsonParam,
  parseServiceNowResponse,
  readRecordArray,
  readString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

/** Requests per batch. ServiceNow ends a batch after 30 seconds and returns the rest unserviced. */
const MAX_BATCH_REQUESTS = 100

interface BatchItem {
  id: string
  method: string
  url: string
  headers: Record<string, string>
  body?: unknown
}

/** The caller's requests, checked the way a single REST request is. */
function batchItems(value: unknown): BatchItem[] {
  const parsed = parseJsonParam(value, 'requests')
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('requests must be a non-empty JSON array')
  }
  if (parsed.length > MAX_BATCH_REQUESTS) {
    throw new Error(`A batch can hold at most ${MAX_BATCH_REQUESTS} requests`)
  }
  return parsed.map((item, index) => {
    if (!isRecord(item)) throw new Error(`requests[${index}] must be an object`)
    const method = String(item.method || 'GET').toUpperCase()
    if (!REST_METHODS.has(method)) {
      throw new Error(`requests[${index}].method must be GET, POST, PUT, PATCH or DELETE`)
    }
    return {
      id: item.id === undefined || item.id === null ? String(index + 1) : String(item.id),
      method,
      url: checkInstanceApiPath(item.url),
      headers: restRequestHeaders(item.headers),
      body: item.body,
    }
  })
}

function decodeBody(encoded: unknown): unknown {
  if (typeof encoded !== 'string' || !encoded) return null
  const text = Buffer.from(encoded, 'base64').toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export const batchTool: ToolConfig<ServiceNowBatchParams, ServiceNowBatchResponse> = {
  id: 'servicenow_batch',
  name: 'ServiceNow Batch Request',
  description:
    'Send several ServiceNow REST requests in one call with the Batch API. Each runs with its own access checks; requests not reached in 30 seconds come back as unserviced.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    requests: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array of requests, each {id?, method, url, headers?, body?}. url is a path starting with /api/ and may include a query string; body is a JSON value or text and is Base64-encoded for you.',
    },
  },

  readsWhen: (params) => {
    try {
      return batchItems(params.requests).every((item) =>
        isReadRequest(item.method, Object.keys(item.headers))
      )
    } catch {
      return false
    }
  },

  request: {
    url: (params) => `${normalizeInstanceUrl(params.instanceUrl)}/api/now/v1/batch`,
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => ({
      rest_requests: batchItems(params.requests).map((item) => {
        const hasBody = item.body !== undefined && item.body !== null && item.body !== ''
        const headers = withRestHeaders(
          {
            Accept: 'application/json',
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          },
          item.headers
        )
        return {
          id: item.id,
          method: item.method,
          url: item.url,
          headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
          exclude_response_headers: true,
          ...(hasBody
            ? {
                body: Buffer.from(
                  typeof item.body === 'string' ? item.body : JSON.stringify(item.body)
                ).toString('base64'),
              }
            : {}),
        }
      }),
    }),
  },

  transformResponse: async (response: Response) => {
    const data = (await parseServiceNowResponse(response)) as Record<string, unknown>
    return {
      success: true,
      output: {
        responses: readRecordArray(data, 'serviced_requests').map((item) => ({
          id: readString(item, 'id'),
          statusCode: toNumberOrNull(item.status_code),
          statusText: readString(item, 'status_text'),
          body: decodeBody(item.body),
          errorMessage: readString(item, 'error_message'),
          executionTime: toNumberOrNull(item.execution_time),
        })),
        unserviced: Array.isArray(data.unserviced_requests)
          ? data.unserviced_requests.map(String)
          : [],
      },
    }
  },

  outputs: {
    responses: {
      type: 'array',
      description: 'One entry per request that ran, in the order ServiceNow returns them',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The id given to the request' },
          statusCode: { type: 'number', description: 'HTTP status code of the request' },
          statusText: { type: 'string', description: 'HTTP status text' },
          body: {
            type: 'json',
            description: 'Decoded response body: parsed JSON when it is JSON, otherwise text',
          },
          errorMessage: { type: 'string', description: 'Error message, if any' },
          executionTime: { type: 'number', description: 'Time the request took, in milliseconds' },
        },
      },
    },
    unserviced: {
      type: 'array',
      description: 'Ids of requests not run because the batch hit a size or time limit',
    },
  },
}
