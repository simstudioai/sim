import { toRecord } from '@sim/utils/object'
import {
  createPinnedConnectionPool,
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { extractGraphErrorMessage } from '@/tools/microsoft_ad/utils'

const MAX_UPLOAD_RESPONSE_BYTES = 2 * 1024 * 1024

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

/**
 * Sends `content` to a Graph upload session in sequential fragments of `fragmentBytes` and returns
 * the final response's JSON body (`{}` when Graph returns none, as Outlook attachment sessions do).
 *
 * The URL is preauthenticated and on another host: Graph documents that an `Authorization` header
 * can fail the request with a 401, so none is sent. It comes from a Graph response rather than
 * configuration, so it is validated and pinned under the `contentFetch` profile, and the fragments
 * share one pinned connection.
 */
export async function uploadToGraphSession(
  uploadUrl: string,
  content: Buffer,
  fragmentBytes: number,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  if (content.length === 0) {
    throw new GraphUploadSessionError('Cannot upload an empty file through an upload session', 400)
  }
  signal?.throwIfAborted()
  const validation = await validateUrlWithDNS(uploadUrl, 'uploadUrl', 'contentFetch')
  signal?.throwIfAborted()
  if (!validation.isValid) {
    throw new GraphUploadSessionError(validation.error || 'Invalid upload URL', 502)
  }

  const connections = createPinnedConnectionPool()
  try {
    let text = ''
    for (let start = 0; start < content.length; start += fragmentBytes) {
      const fragment = content.subarray(start, start + fragmentBytes)
      const response = await secureFetchWithPinnedIP(uploadUrl, validation.resolvedIP, {
        method: 'PUT',
        headers: {
          'Content-Length': String(fragment.length),
          'Content-Range': `bytes ${start}-${start + fragment.length - 1}/${content.length}`,
        },
        body: fragment,
        maxResponseBytes: MAX_UPLOAD_RESPONSE_BYTES,
        profile: 'contentFetch',
        connectionPool: connections,
        signal,
      })
      text = await response.text()
      signal?.throwIfAborted()
      if (!response.ok) {
        throw new GraphUploadSessionError(
          extractGraphErrorMessage(parseJson(text), `Upload failed with HTTP ${response.status}`),
          response.status
        )
      }
    }
    return parseJson(text)
  } finally {
    connections.destroy()
  }
}
