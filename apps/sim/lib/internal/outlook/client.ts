import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import { OutlookOperationError } from '@/lib/internal/outlook/errors'

const MICROSOFT_GRAPH_RESPONSE_MAX_BYTES = 10 * 1024 * 1024

export type OutlookJsonObject = Record<string, unknown>

function parseJson(text: string): OutlookJsonObject {
  if (!text) return {}
  return toRecord(JSON.parse(text))
}

function graphErrorMessage(data: OutlookJsonObject, fallback: string): string {
  const error = toRecord(data.error)
  return typeof error.message === 'string' && error.message ? error.message : fallback
}

export class OutlookClient {
  constructor(private readonly accessToken: string) {}

  private url(path: string): string {
    return microsoftGraphUrl(`/v1.0${path}`)
  }

  async json(
    path: string,
    init: RequestInit,
    fallbackError: string,
    signal?: AbortSignal
  ): Promise<OutlookJsonObject> {
    signal?.throwIfAborted()
    const response = await outboundFetch(this.url(path), {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.accessToken}`,
        ...init.headers,
      },
      signal,
    })
    const text = await readResponseTextWithLimit(response, {
      maxBytes: MICROSOFT_GRAPH_RESPONSE_MAX_BYTES,
      label: 'Microsoft Graph response',
      signal,
    })
    signal?.throwIfAborted()

    let data: OutlookJsonObject
    try {
      data = parseJson(text)
    } catch (error) {
      if (!response.ok) throw new OutlookOperationError(fallbackError, response.status)
      throw new Error(getErrorMessage(error, 'Microsoft Graph returned invalid JSON'))
    }
    if (!response.ok) {
      throw new OutlookOperationError(graphErrorMessage(data, fallbackError), response.status)
    }
    return data
  }

  async empty(
    path: string,
    init: RequestInit,
    fallbackError: string,
    signal?: AbortSignal
  ): Promise<void> {
    signal?.throwIfAborted()
    const response = await outboundFetch(this.url(path), {
      ...init,
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        ...init.headers,
      },
      signal,
    })
    if (!response.ok) {
      const text = await readResponseTextWithLimit(response, {
        maxBytes: MICROSOFT_GRAPH_RESPONSE_MAX_BYTES,
        label: 'Microsoft Graph error response',
        signal,
      })
      let data: OutlookJsonObject = {}
      try {
        data = parseJson(text)
      } catch {
        data = {}
      }
      throw new OutlookOperationError(graphErrorMessage(data, fallbackError), response.status)
    }
    await response.body?.cancel()
    signal?.throwIfAborted()
  }

  async buffer(
    path: string,
    maxBytes: number,
    fallbackError: string,
    signal?: AbortSignal
  ): Promise<{ buffer: Buffer; contentType: string | null }> {
    signal?.throwIfAborted()
    const response = await outboundFetch(this.url(path), {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal,
    })
    if (!response.ok) {
      let data: OutlookJsonObject = {}
      try {
        data = parseJson(
          await readResponseTextWithLimit(response, {
            maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
            label: 'Microsoft Graph error response',
            signal,
          })
        )
      } catch {
        signal?.throwIfAborted()
      }
      throw new OutlookOperationError(graphErrorMessage(data, fallbackError), response.status)
    }
    const buffer = await readResponseToBufferWithLimit(response, {
      maxBytes,
      label: 'Outlook attachment',
      signal,
    })
    signal?.throwIfAborted()
    return { buffer, contentType: response.headers.get('content-type') }
  }
}
