import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { MAX_TOOL_RESPONSE_BODY_BYTES } from '@/lib/internal/tool-operations/response-limits'
import { formatAutodeskError } from '@/tools/autodesk/shared'

/** A failed APS or storage call, carrying the status the tool result should report. */
export class AutodeskOperationError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'AutodeskOperationError'
  }
}

export interface AutodeskJsonResult {
  status: number
  data: unknown
  headers: Headers
}

function parseJsonText(text: string): unknown {
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Calls an APS endpoint on developer.api.autodesk.com and reads its JSON body within the inline
 * tool-response cap. A non-2xx status throws {@link AutodeskOperationError} with the APS message;
 * an empty 2xx body reads as `null`. `onError` may return a clearer message for a status.
 */
export async function autodeskJsonRequest(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  options: {
    label: string
    signal?: AbortSignal
    maxBytes?: number
    onError?: (status: number, body: unknown) => string | undefined
  }
): Promise<AutodeskJsonResult> {
  options.signal?.throwIfAborted()
  const response = await outboundFetch(url, { ...init, signal: options.signal })
  if (!response.ok) {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: `${options.label} error`,
      signal: options.signal,
    }).catch(() => '')
    const body = parseJsonText(text)
    throw new AutodeskOperationError(
      options.onError?.(response.status, body) ?? formatAutodeskError(response.status, body),
      response.status
    )
  }
  const maxBytes = options.maxBytes ?? MAX_TOOL_RESPONSE_BODY_BYTES
  const text = await readResponseTextWithLimit(response, {
    maxBytes,
    label: options.label,
    signal: options.signal,
  })
  return { status: response.status, data: parseJsonText(text), headers: response.headers }
}

/**
 * Hosts a storage URL returned by APS may point at: S3 for direct uploads and downloads, and
 * Autodesk's own CDN and API hosts for OSS fallback URLs and Model Derivative derivatives. Any
 * other host is refused, so a tampered or unexpected URL is never sent file bytes or cookies.
 */
const STORAGE_HOST_SUFFIXES = ['.amazonaws.com', '.autodesk.com'] as const

function assertAutodeskStorageUrl(value: unknown, label: string): string {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new AutodeskOperationError(`Autodesk returned an invalid ${label}`, 502)
  }
  const url = new URL(value)
  const host = url.hostname.toLowerCase()
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !STORAGE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new AutodeskOperationError(
      `Autodesk returned a ${label} on an unexpected host (${host})`,
      502
    )
  }
  return value
}

type StorageRequestOptions = Omit<SecureFetchOptions, 'profile' | 'maxRedirects' | 'signal'>

/**
 * A request to a pre-signed storage URL (S3 or Autodesk's CDN), SSRF-guarded and without
 * redirects. The URL itself carries the authorization, so no APS bearer token is ever sent.
 */
export async function storageRequest(
  url: string,
  options: StorageRequestOptions,
  label: string,
  signal?: AbortSignal
): Promise<SecureFetchResponse> {
  signal?.throwIfAborted()
  return secureFetchWithValidation(
    assertAutodeskStorageUrl(url, label),
    { ...options, profile: 'contentFetch', maxRedirects: 0, signal },
    label
  )
}

/** Reads a storage download into memory within `maxBytes`; a non-2xx status throws. */
export async function readStorageDownload(
  response: SecureFetchResponse,
  options: { maxBytes: number; label: string; signal?: AbortSignal }
): Promise<Buffer> {
  if (!response.ok) {
    const text = await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: `${options.label} error`,
      signal: options.signal,
    }).catch(() => '')
    throw new AutodeskOperationError(
      `${options.label} failed with HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`,
      response.status === 403 || response.status === 404 ? response.status : 502
    )
  }
  return readResponseToBufferWithLimit(response, options)
}
