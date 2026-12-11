import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import {
  createPinnedConnectionPool,
  type SecureFetchOptions,
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { extractGraphErrorMessage } from '@/tools/microsoft_ad/utils'

const MAX_UPLOAD_RESPONSE_BYTES = 2 * 1024 * 1024
const SESSION_CANCEL_TIMEOUT_MS = 10_000

const GRAPH_UPLOAD_UNIT_BYTES = 320 * 1024

/**
 * Outlook attachment sessions take "up to 4 MB each time": ten 320 KiB units fit under that.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/attachment-createuploadsession
 */
export const OUTLOOK_UPLOAD_FRAGMENT_BYTES = 10 * GRAPH_UPLOAD_UNIT_BYTES

/**
 * OneDrive sessions need every fragment but the last to be a multiple of 320 KiB, under 60 MiB;
 * Microsoft recommends 5–10 MiB.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
 */
export const ONEDRIVE_UPLOAD_FRAGMENT_BYTES = 32 * GRAPH_UPLOAD_UNIT_BYTES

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
 * A failed or cancelled upload deletes the session.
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
  const fragments = fragmentsOf(content, fragmentBytes)
  try {
    signal?.throwIfAborted()
    let start = 0
    for (let next = await fragments.next(); !next.done; next = await fragments.next()) {
      const fragment = next.value
      const end = start + fragment.length
      const isLast = end === totalBytes
      // Graph commits the file on the fragment that reaches the declared total, so confirm nothing
      // follows it before sending it.
      if (end > totalBytes || (isLast && !(await fragments.next()).done)) {
        throw new GraphUploadSessionError('File is larger than its expected size', 500)
      }
      signal?.throwIfAborted()
      const response = await request({
        method: 'PUT',
        headers: {
          'Content-Length': String(fragment.length),
          'Content-Range': `bytes ${start}-${end - 1}/${totalBytes}`,
        },
        body: fragment,
        signal,
      })
      const body = parseJson(await response.text())
      signal?.throwIfAborted()
      if (!response.ok) {
        throw new GraphUploadSessionError(
          extractGraphErrorMessage(body, `Upload failed with HTTP ${response.status}`),
          response.status
        )
      }
      if (isLast) {
        if (response.status === 202) {
          throw new GraphUploadSessionError('Microsoft Graph did not finish the upload', 502)
        }
        return body
      }
      start = end
    }
    throw new GraphUploadSessionError('File is smaller than its expected size', 500)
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
