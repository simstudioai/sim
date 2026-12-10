import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import {
  MAX_JSON_API_RESPONSE_BYTES,
  type SecureFetchResponse,
} from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  googleApiErrorMessage,
  requestGoogleDrive,
  responseErrorObject,
} from '@/lib/internal/google-drive/client'
import { GoogleDriveOperationError } from '@/lib/internal/google-drive/errors'

const logger = createLogger('GoogleDriveResumableUpload')

/** Google documents simple and multipart uploads for content of 5 MB or less. */
export const RESUMABLE_UPLOAD_THRESHOLD_BYTES = 5 * 1024 * 1024

/** Chunks other than the last must be multiples of 256 KiB. */
const CHUNK_BYTES = 32 * 256 * 1024

/** Consecutive failed attempts (5xx, 429, network) tolerated before giving up. */
const MAX_CONSECUTIVE_FAILURES = 5

const UPLOAD_ORIGIN = 'https://www.googleapis.com'

interface GoogleDriveResumableUploadOptions {
  accessToken: string
  /** `files.create` (POST) or `files.update` (PATCH) URL with `uploadType=resumable`. */
  initUrl: string
  initMethod: 'POST' | 'PATCH'
  metadata: Record<string, unknown>
  content: Buffer
  contentType: string
  signal?: AbortSignal
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

/** The first byte Google has not yet stored, read from a 308 `Range: bytes=0-N` header. */
function nextOffsetFromRange(range: string | null): number {
  if (!range) return 0
  const match = /bytes=0-(\d+)/.exec(range)
  return match ? Number(match[1]) + 1 : 0
}

async function failWithProviderError(
  response: SecureFetchResponse,
  fallback: string,
  signal?: AbortSignal
): Promise<never> {
  const data = await responseErrorObject(response, signal)
  throw new GoogleDriveOperationError(response.status, {
    success: false,
    error: googleApiErrorMessage(data, fallback),
  })
}

async function startSession(options: GoogleDriveResumableUploadOptions): Promise<string> {
  const response = await requestGoogleDrive({
    accessToken: options.accessToken,
    body: JSON.stringify(options.metadata),
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': options.contentType,
      'X-Upload-Content-Length': String(options.content.length),
    },
    label: 'resumableSessionUrl',
    method: options.initMethod,
    signal: options.signal,
    url: options.initUrl,
  })
  if (!response.ok) {
    await failWithProviderError(response, 'Failed to start Google Drive upload', options.signal)
  }
  await response.text()
  const sessionUri = response.headers.get('location')
  if (!sessionUri || new URL(sessionUri).origin !== UPLOAD_ORIGIN) {
    throw new GoogleDriveOperationError(502, {
      success: false,
      error: 'Google Drive did not return a valid upload session',
    })
  }
  return sessionUri
}

/**
 * Uploads `content` through a Drive resumable upload session in 256 KiB-aligned chunks.
 * After a 5xx, 429, or dropped connection it asks the session how many bytes arrived and
 * continues from there, giving up after {@link MAX_CONSECUTIVE_FAILURES} failures in a row.
 * Resolves with the final 200/201 response, whose body is the file resource.
 */
export async function uploadGoogleDriveResumable(
  options: GoogleDriveResumableUploadOptions
): Promise<SecureFetchResponse> {
  const { accessToken, content, signal } = options
  const total = content.length
  const sessionUri = await startSession(options)

  let offset = 0
  /** Highest offset Google has confirmed; only advancing past it resets `failures`. */
  let confirmed = 0
  let failures = 0
  let queryStatus = false

  while (true) {
    signal?.throwIfAborted()
    const end = Math.min(offset + CHUNK_BYTES, total)
    let response: SecureFetchResponse | null = null
    try {
      response = await requestGoogleDrive(
        queryStatus
          ? {
              accessToken,
              headers: { 'Content-Length': '0', 'Content-Range': `bytes */${total}` },
              label: 'resumableSessionUrl',
              maxResponseBytes: MAX_JSON_API_RESPONSE_BYTES,
              method: 'PUT',
              signal,
              url: sessionUri,
            }
          : {
              accessToken,
              body: content.subarray(offset, end),
              headers: {
                'Content-Length': String(end - offset),
                'Content-Range': `bytes ${offset}-${end - 1}/${total}`,
              },
              label: 'resumableSessionUrl',
              maxResponseBytes: MAX_JSON_API_RESPONSE_BYTES,
              method: 'PUT',
              signal,
              url: sessionUri,
            }
      )
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof GoogleDriveOperationError || isPayloadSizeLimitError(error)) throw error
      logger.warn('Google Drive upload request failed, querying session status', {
        error: getErrorMessage(error),
        offset,
      })
    }

    if (response && (response.status === 200 || response.status === 201)) return response

    if (response?.status === 308) {
      await response.text()
      const wasStatusQuery = queryStatus
      const reported = nextOffsetFromRange(response.headers.get('range'))
      if (reported >= total) {
        // Every byte is stored but the session never finalized: query again after a backoff.
        queryStatus = true
      } else {
        offset = reported
        queryStatus = false
        if (reported > confirmed) {
          confirmed = reported
          failures = 0
          continue
        }
        // A status query only locates the resume point; the failed PUT was already counted.
        if (wasStatusQuery) continue
      }
    } else if (response && response.status === 404) {
      await failWithProviderError(
        response,
        'Google Drive upload session expired; run the upload again',
        signal
      )
    } else if (response && !isRetryableStatus(response.status)) {
      await failWithProviderError(response, 'Failed to upload file to Google Drive', signal)
    } else {
      queryStatus = true
    }

    failures++
    if (failures > MAX_CONSECUTIVE_FAILURES) {
      if (response && response.status !== 308) {
        await failWithProviderError(response, 'Failed to upload file to Google Drive', signal)
      }
      throw new GoogleDriveOperationError(502, {
        success: false,
        error: 'Google Drive upload did not make progress after repeated attempts',
      })
    }
    const retryAfterMs = response ? parseRetryAfter(response.headers.get('retry-after')) : null
    if (response && response.status !== 308) await response.text().catch(() => '')
    await interruptibleSleep(backoffWithJitter(failures, retryAfterMs), signal)
  }
}
