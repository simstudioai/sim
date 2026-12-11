import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import {
  consumeOrCancelBody,
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { MAX_TOOL_RESPONSE_BODY_BYTES } from '@/lib/internal/tool-operations/response-limits'
import { formatAutodeskError } from '@/tools/autodesk/shared'
import { upgradeAutodeskHttpUrl } from '@/tools/autodesk_oss/utils'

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
  if (!text.trim()) return { status: response.status, data: null, headers: response.headers }
  try {
    return { status: response.status, data: JSON.parse(text), headers: response.headers }
  } catch {
    throw new AutodeskOperationError(`${options.label} was not valid JSON`, 502)
  }
}

/**
 * S3 endpoints a signed upload or download URL may use: `s3`, `s3-accelerate`, `s3-<region>`, or
 * `s3.<region>` (optionally `dualstack`), with or without a virtual-hosted bucket label in front.
 * Other AWS hosts (API Gateway, Lambda URLs) never match.
 */
const S3_HOST_PATTERN =
  /(?:^|\.)s3(?:-accelerate|-[a-z0-9-]+)?(?:\.dualstack)?(?:\.[a-z0-9-]+)?\.amazonaws\.com$/

/**
 * Whether a storage URL host is S3 (direct uploads and downloads) or Autodesk's own CDN and API
 * hosts (OSS fallback URLs, Model Derivative derivatives). Any other host is refused, so a
 * tampered or unexpected URL is never sent file bytes or cookies.
 */
function isStorageHost(host: string): boolean {
  return S3_HOST_PATTERN.test(host) || host === 'autodesk.com' || host.endsWith('.autodesk.com')
}

function assertAutodeskStorageUrl(value: unknown, label: string): string {
  if (typeof value !== 'string' || !URL.canParse(value)) {
    throw new AutodeskOperationError(`Autodesk returned an invalid ${label}`, 502)
  }
  const upgraded = upgradeAutodeskHttpUrl(value)
  const url = new URL(upgraded)
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new AutodeskOperationError(`Autodesk returned an insecure ${label}`, 502)
  }
  if (!isStorageHost(host)) {
    throw new AutodeskOperationError(
      `Autodesk returned a ${label} on an unexpected host (${host})`,
      502
    )
  }
  return upgraded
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

/**
 * Reads a storage download into memory within `maxBytes`; a non-2xx status throws. Only the status
 * is reported: an S3 error body carries the signing key ID and request IDs, which the caller does
 * not need.
 */
export async function readStorageDownload(
  response: SecureFetchResponse,
  options: { maxBytes: number; label: string; signal?: AbortSignal }
): Promise<Buffer> {
  if (!response.ok) {
    await consumeOrCancelBody(response).catch(() => {})
    throw new AutodeskOperationError(
      `${options.label} failed with HTTP ${response.status}`,
      response.status === 403 || response.status === 404 ? response.status : 502
    )
  }
  return readResponseToBufferWithLimit(response, options)
}
