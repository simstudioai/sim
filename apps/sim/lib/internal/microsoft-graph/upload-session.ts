import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { toRecord } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { isRetryableNetworkError } from '@/lib/core/errors/retryable-infrastructure'
import {
  createPinnedConnectionPool,
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { extractGraphErrorMessage } from '@/tools/microsoft_ad/utils'

const MAX_UPLOAD_RESPONSE_BYTES = 2 * 1024 * 1024
const SESSION_CANCEL_TIMEOUT_MS = 10_000
const MAX_FRAGMENT_ATTEMPTS = 3

const GRAPH_UPLOAD_UNIT_BYTES = 320 * 1024

/**
 * Outlook attachment sessions take "up to 4 MB each time": ten 320 KiB units fit under that.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/attachment-createuploadsession
 */
export const OUTLOOK_UPLOAD_FRAGMENT_BYTES = 10 * GRAPH_UPLOAD_UNIT_BYTES

/**
 * OneDrive and SharePoint sessions need every fragment but the last to be a multiple of 320 KiB, under 60 MiB;
 * Microsoft recommends 5–10 MiB.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
 */
export const DRIVE_UPLOAD_FRAGMENT_BYTES = 32 * GRAPH_UPLOAD_UNIT_BYTES

const logger = createLogger('GraphUploadSession')

/** Thrown when an upload-session request fails, carrying Graph's HTTP status and message. */
export class GraphUploadSessionError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'GraphUploadSessionError'
  }
}

function parseJson(text: string): Record<string, unknown> {
  try {
    return text ? toRecord(JSON.parse(text)) : {}
  } catch {
    return {}
  }
}

/** 507 Insufficient Storage is a full drive, which a retry cannot fix. */
function isRetryable(status: number): boolean {
  return status === 429 || (status >= 500 && status !== 507)
}

/**
 * What Graph can answer when a retry sends the last range of a file it has already saved: the
 * session is gone, or the file now conflicts with the upload's own precondition.
 */
const ALREADY_SAVED_STATUSES = new Set([404, 409, 412, 416])

/** Splits bytes into fragments of exactly `size`, plus a shorter final one. */
async function* fragmentsOf(
  content: AsyncIterable<Buffer> | Iterable<Buffer>,
  size: number
): AsyncGenerator<Buffer> {
  let pending: Buffer[] = []
  let pendingBytes = 0
  for await (const chunk of content) {
    let rest = chunk
    while (pendingBytes + rest.length >= size) {
      const taken = rest.subarray(0, size - pendingBytes)
      yield pendingBytes === 0 ? taken : Buffer.concat([...pending, taken], size)
      rest = rest.subarray(taken.length)
      pending = []
      pendingBytes = 0
    }
    if (rest.length > 0) {
      pending.push(rest)
      pendingBytes += rest.length
    }
  }
  if (pendingBytes > 0) yield Buffer.concat(pending, pendingBytes)
}

interface GraphSessionUpload {
  uploadUrl: string
  /** The bytes to send, read one fragment at a time. A buffer already in memory goes in an array. */
  content: AsyncIterable<Buffer> | Iterable<Buffer>
  /** Exact size of `content`; the upload fails before Graph commits the file if they differ. */
  totalBytes: number
  fragmentBytes: number
  signal?: AbortSignal
}

/**
 * Sends `content` to a Graph upload session in sequential fragments of `fragmentBytes` and returns
 * the final response's JSON body (`{}` when Graph returns none, as Outlook attachment sessions do).
 * Throttling, server errors and dropped connections are retried. A failed or cancelled upload
 * deletes the session.
 *
 * The URL is preauthenticated and on another host: Graph documents that an `Authorization` header
 * can fail the request with a 401, so none is sent. It comes from a Graph response rather than
 * configuration, so it is validated and pinned under the `contentFetch` profile, and the fragments
 * share one pinned connection.
 */
export async function uploadToGraphSession({
  uploadUrl,
  content,
  totalBytes,
  fragmentBytes,
  signal,
}: GraphSessionUpload): Promise<Record<string, unknown>> {
  if (totalBytes === 0) {
    throw new GraphUploadSessionError('Cannot upload an empty file through an upload session', 400)
  }
  const validation = await validateUrlWithDNS(uploadUrl, 'uploadUrl', 'contentFetch')
  if (!validation.isValid) {
    throw new GraphUploadSessionError(validation.error || 'Invalid upload URL', 502)
  }

  const connectionPool = createPinnedConnectionPool()
  const request = (init: Pick<SecureFetchOptions, 'method' | 'headers' | 'body' | 'signal'>) =>
    secureFetchWithPinnedIP(uploadUrl, validation.resolvedIP, {
      ...init,
      maxResponseBytes: MAX_UPLOAD_RESPONSE_BYTES,
      profile: 'contentFetch',
      connectionPool,
    })

  /**
   * Whether the session already holds every byte before `end`. A retried fragment that Graph
   * stored before failing the first attempt comes back 416; the session status says so.
   */
  const holdsBytesBefore = async (end: number): Promise<boolean> => {
    const response = await request({ method: 'GET', signal })
    const { nextExpectedRanges } = parseJson(await response.text())
    if (!response.ok || !Array.isArray(nextExpectedRanges)) return false
    return Number.parseInt(nextExpectedRanges[0], 10) >= end
  }

  /** Sends the bytes from `start`, and returns Graph's answer to the range that completes the file. */
  const sendFragment = async (
    fragment: Buffer,
    start: number
  ): Promise<Record<string, unknown> | undefined> => {
    const end = start + fragment.length
    const isLast = end === totalBytes
    let mayBeStored = false
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted()
      let response: SecureFetchResponse
      let body: Record<string, unknown>
      try {
        response = await request({
          method: 'PUT',
          headers: {
            'Content-Length': String(fragment.length),
            'Content-Range': `bytes ${start}-${end - 1}/${totalBytes}`,
          },
          body: fragment,
          signal,
        })
        // A refusal stands on its status alone, so losing its message is not a dropped upload.
        const text = response.ok ? response.text() : response.text().catch(() => '')
        body = parseJson(await text)
      } catch (error) {
        if (!isRetryableNetworkError(error) || attempt >= MAX_FRAGMENT_ATTEMPTS) throw error
        mayBeStored = true
        await interruptibleSleep(backoffWithJitter(attempt, null), signal)
        continue
      }
      signal?.throwIfAborted()
      if (response.ok) {
        if (!isLast) return undefined
        if (response.status === 202) {
          throw new GraphUploadSessionError('Microsoft Graph did not finish the upload', 502)
        }
        return body
      }
      if (isRetryable(response.status) && attempt < MAX_FRAGMENT_ATTEMPTS) {
        if (response.status !== 429) mayBeStored = true
        await interruptibleSleep(
          backoffWithJitter(attempt, parseRetryAfter(response.headers.get('retry-after'))),
          signal
        )
        continue
      }
      // Only a range before the last can be confirmed: completing the file ends the session.
      if (response.status === 416 && attempt > 1 && !isLast && (await holdsBytesBefore(end))) {
        return undefined
      }
      if (isLast && mayBeStored && ALREADY_SAVED_STATUSES.has(response.status)) {
        throw new GraphUploadSessionError(
          'Microsoft Graph did not confirm that the upload was saved',
          502
        )
      }
      throw new GraphUploadSessionError(
        extractGraphErrorMessage(body, `Upload failed with HTTP ${response.status}`),
        response.status
      )
    }
  }

  const fragments = fragmentsOf(content, fragmentBytes)
  try {
    signal?.throwIfAborted()
    const changedSize = () =>
      new GraphUploadSessionError('File changed size while it was being uploaded', 500)
    let start = 0
    for (let next = await fragments.next(); !next.done; next = await fragments.next()) {
      const end = start + next.value.length
      // Graph refuses a short fragment anywhere but the end of the file.
      if (end > totalBytes || (end < totalBytes && next.value.length < fragmentBytes)) {
        throw changedSize()
      }
      // Graph commits the file on the fragment that reaches the declared total, so confirm nothing
      // follows it before sending it.
      if (end === totalBytes && !(await fragments.next()).done) throw changedSize()
      const completed = await sendFragment(next.value, start)
      if (completed) return completed
      start = end
    }
    throw changedSize()
  } catch (error) {
    try {
      // The run's signal may already be aborted, so the cleanup gets its own short deadline.
      const response = await request({
        method: 'DELETE',
        signal: AbortSignal.timeout(SESSION_CANCEL_TIMEOUT_MS),
      })
      await response.body?.cancel()
      if (!response.ok && response.status !== 404) {
        logger.warn('Graph refused to cancel an upload session', { status: response.status })
      }
    } catch (cancelError) {
      logger.warn('Failed to cancel Graph upload session', { error: getErrorMessage(cancelError) })
    }
    throw error
  } finally {
    await fragments.return(undefined)
    connectionPool.destroy()
  }
}
