import { toArray, toRecord } from '@sim/utils/object'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  MAX_JSON_API_RESPONSE_BYTES,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { AutodeskDocsOperationError } from '@/lib/internal/autodesk-docs/errors'
import { autodeskApiUrl, autodeskHeaders, formatAutodeskError } from '@/tools/autodesk/shared'
import { dataManagementHeaders } from '@/tools/autodesk_docs/utils'
import { upgradeAutodeskHttpUrl } from '@/tools/autodesk_oss/utils'

/** How long a signed S3 URL stays valid; uploads and downloads start right after they are issued. */
const SIGNED_URL_MINUTES = 10

export interface AutodeskDocsAuth {
  accessToken: string
  userId?: string
}

/**
 * Reads a JSON body. An unreadable error body reads as `null` so the status still reports; an
 * unreadable success body throws, so its real cause surfaces instead of a missing-field message.
 */
async function readJson(response: Response, label: string, signal?: AbortSignal) {
  if (!response.ok) {
    return readResponseJsonWithLimit<unknown>(response, {
      maxBytes: MAX_JSON_API_RESPONSE_BYTES,
      label,
      signal,
    }).catch(() => null)
  }
  const text = await readResponseTextWithLimit(response, {
    maxBytes: MAX_JSON_API_RESPONSE_BYTES,
    label,
    signal,
  })
  if (!text.trim()) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new AutodeskDocsOperationError(`${label} was not valid JSON`, 502)
  }
}

async function requestAps(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: unknown },
  label: string,
  signal?: AbortSignal
): Promise<unknown> {
  signal?.throwIfAborted()
  const response = await outboundFetch(url, {
    method: init.method,
    headers: init.headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    redirect: 'error',
    signal,
  })
  const body = await readJson(response, label, signal)
  if (!response.ok) {
    throw new AutodeskDocsOperationError(
      formatAutodeskError(response.status, body),
      response.status
    )
  }
  return body
}

/** A Data Management call (no region header; `x-user-id` when set). */
export function dataManagementRequest(
  auth: AutodeskDocsAuth,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  return requestAps(
    autodeskApiUrl(path),
    { method, headers: dataManagementHeaders(auth, { json: body !== undefined }), body },
    'Autodesk Data Management response',
    signal
  )
}

function ossObjectPath(bucketKey: string, objectKey: string, suffix: string): string {
  return `/oss/v2/buckets/${encodeURIComponent(bucketKey)}/objects/${encodeURIComponent(objectKey)}/${suffix}`
}

/**
 * An OSS call on a Data Management storage object, made with the same token as the Data
 * Management calls (as the APS upload and download tutorials do). OSS takes no `x-user-id`.
 */
function ossRequest(
  auth: AutodeskDocsAuth,
  method: 'GET' | 'POST',
  url: string,
  body: unknown,
  signal?: AbortSignal
): Promise<unknown> {
  return requestAps(
    url,
    {
      method,
      headers: autodeskHeaders({
        accessToken: auth.accessToken,
        regionHeader: false,
        ...(body === undefined ? {} : { contentType: 'application/json' }),
      }),
      body,
    },
    'Autodesk OSS response',
    signal
  )
}

export interface SignedUpload {
  uploadKey: string
  url: string
}

export async function getSignedUploadUrl(
  auth: AutodeskDocsAuth,
  object: { bucketKey: string; objectKey: string },
  signal?: AbortSignal
): Promise<SignedUpload> {
  const url = new URL(
    autodeskApiUrl(ossObjectPath(object.bucketKey, object.objectKey, 'signeds3upload'))
  )
  url.searchParams.set('minutesExpiration', String(SIGNED_URL_MINUTES))
  const body = toRecord(await ossRequest(auth, 'GET', url.toString(), undefined, signal))
  const uploadKey = typeof body.uploadKey === 'string' ? body.uploadKey : ''
  const signedUrl = toArray<unknown>(body.urls).find(
    (entry): entry is string => typeof entry === 'string'
  )
  if (!uploadKey || !signedUrl) {
    throw new AutodeskDocsOperationError('Autodesk did not return a signed upload URL', 502)
  }
  return { uploadKey, url: signedUrl }
}

export async function completeSignedUpload(
  auth: AutodeskDocsAuth,
  object: { bucketKey: string; objectKey: string },
  uploadKey: string,
  signal?: AbortSignal
): Promise<string> {
  const body = toRecord(
    await ossRequest(
      auth,
      'POST',
      autodeskApiUrl(ossObjectPath(object.bucketKey, object.objectKey, 'signeds3upload')),
      { uploadKey },
      signal
    )
  )
  const objectId = typeof body.objectId === 'string' ? body.objectId : ''
  if (!objectId) {
    throw new AutodeskDocsOperationError('Autodesk did not confirm the uploaded file', 502)
  }
  return objectId
}

export interface SignedDownload {
  url: string
  size: number | null
}

/**
 * A signed S3 URL for the object's bytes. A large object can come back `chunked` (one URL per byte
 * range); asking again with `public-resource-fallback=true` returns a single URL instead. A
 * `fallback` URL on an `http:` Autodesk host is moved to `https:`.
 */
export async function getSignedDownloadUrl(
  auth: AutodeskDocsAuth,
  object: { bucketKey: string; objectKey: string },
  signal?: AbortSignal
): Promise<SignedDownload> {
  const request = async (fallback: boolean) => {
    const url = new URL(
      autodeskApiUrl(ossObjectPath(object.bucketKey, object.objectKey, 'signeds3download'))
    )
    url.searchParams.set('minutesExpiration', String(SIGNED_URL_MINUTES))
    if (fallback) url.searchParams.set('public-resource-fallback', 'true')
    return toRecord(await ossRequest(auth, 'GET', url.toString(), undefined, signal))
  }
  let body = await request(false)
  if (body.status === 'chunked') body = await request(true)
  const url = typeof body.url === 'string' ? body.url : ''
  if (!url || (body.status !== 'complete' && body.status !== 'fallback')) {
    const status = typeof body.status === 'string' ? body.status : 'unknown'
    throw new AutodeskDocsOperationError(
      `Autodesk could not provide a download URL for this file (status: ${status})`,
      502
    )
  }
  return {
    url: upgradeAutodeskHttpUrl(url),
    size: typeof body.size === 'number' ? body.size : null,
  }
}

async function fetchSignedUrl(
  url: string,
  init: { method: 'GET' | 'PUT'; body?: Uint8Array; maxResponseBytes: number },
  signal?: AbortSignal
): Promise<SecureFetchResponse> {
  const validation = await validateUrlWithDNS(url, 'signedUrl', 'contentFetch')
  signal?.throwIfAborted()
  if (!validation.isValid) {
    throw new AutodeskDocsOperationError(
      validation.error || 'Autodesk returned an invalid signed URL',
      502
    )
  }
  return secureFetchWithPinnedIP(url, validation.resolvedIP, {
    profile: 'contentFetch',
    method: init.method,
    ...(init.body ? { body: init.body } : {}),
    maxResponseBytes: init.maxResponseBytes,
    signal,
  })
}

/** PUTs the bytes to a signed S3 URL. S3 authenticates by the URL itself: no Authorization header. */
export async function putSignedUpload(url: string, buffer: Buffer, signal?: AbortSignal) {
  const response = await fetchSignedUrl(
    url,
    { method: 'PUT', body: new Uint8Array(buffer), maxResponseBytes: DEFAULT_MAX_ERROR_BODY_BYTES },
    signal
  )
  if (response.ok) return
  await readResponseTextWithLimit(response, {
    maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
    label: 'Autodesk signed upload error response',
    signal,
  }).catch(() => '')
  throw new AutodeskDocsOperationError(
    `Failed to upload the file bytes to Autodesk storage (HTTP ${response.status})`,
    502
  )
}

/** Reads a signed S3 download URL into memory, refusing anything over `maxBytes`. */
export async function downloadSignedUrl(
  url: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<{ buffer: Buffer; contentType: string | null }> {
  const response = await fetchSignedUrl(url, { method: 'GET', maxResponseBytes: maxBytes }, signal)
  if (!response.ok) {
    throw new AutodeskDocsOperationError(
      `Failed to download the file from Autodesk storage (HTTP ${response.status})`,
      502
    )
  }
  const buffer = await readResponseToBufferWithLimit(response, {
    maxBytes,
    label: 'Autodesk file download',
    signal,
  })
  return { buffer, contentType: response.headers.get('content-type') }
}
