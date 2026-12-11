import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import {
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  secureFetchWithValidation,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import { graphPathSegment } from '@/tools/sharepoint/utils'

interface GraphErrorBody {
  error?: { message?: string }
}

export interface SharePointDriveItemMetadata {
  id?: string
  name?: string
  size?: number
  folder?: Record<string, unknown>
  file?: { mimeType?: string }
}

/**
 * Largest file Download File returns. The bytes are held in memory before they become an
 * execution file, so this follows the shared buffered-transfer ceiling rather than Graph's limits.
 */
export const MAX_SHAREPOINT_DOWNLOAD_BYTES = MAX_FILE_SIZE

export interface SharePointUploadedItem {
  id: string
  name: string
  webUrl: string
  size: number
  createdDateTime?: string
  lastModifiedDateTime?: string
}

export interface SharePointUploadResult {
  ok: boolean
  status: number
  data: SharePointUploadedItem | GraphErrorBody
}

/**
 * Bytes sent per upload-session request. Graph requires every fragment but the last to be a
 * multiple of 320 KiB and each request to stay under 60 MiB; 10 MiB is both (32 × 320 KiB) and
 * inside the 5-10 MiB range Microsoft recommends. Only one fragment is held in memory at a time.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
 */
export const UPLOAD_SESSION_FRAGMENT_BYTES = 10 * 1024 * 1024

const MAX_FRAGMENT_ATTEMPTS = 3

export class SharePointGraphError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'SharePointGraphError'
  }
}

async function readJsonOrEmpty<T>(
  response: SecureFetchResponse,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  try {
    return await readResponseJsonWithLimit<T>(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label,
      signal,
    })
  } catch {
    signal?.throwIfAborted()
    return {} as T
  }
}

function readJson<T>(
  response: SecureFetchResponse,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  return readResponseJsonWithLimit<T>(response, {
    maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
    label,
    signal,
  })
}

function driveItemUrl(driveId: string, itemId: string): string {
  try {
    const drive = graphPathSegment(driveId, 'driveId')
    const item = graphPathSegment(itemId, 'itemId')
    return `https://graph.microsoft.com/v1.0/drives/${drive}/items/${item}`
  } catch (error) {
    throw new SharePointGraphError(getErrorMessage(error, 'Invalid drive item path'), 400)
  }
}

function graphErrorMessage(
  data: SharePointUploadedItem | GraphErrorBody,
  fallback: string
): string {
  return 'error' in data && data.error?.message ? data.error.message : fallback
}

export class SharePointClient {
  constructor(
    private readonly accessToken: string,
    private readonly signal?: AbortSignal
  ) {}

  private get authorization(): string {
    return `Bearer ${this.accessToken}`
  }

  /** Every URL reaching here is a fixed Microsoft Graph endpoint. */
  private async pinnedFetch(
    url: string,
    paramName: string,
    options: Omit<SecureFetchOptions, 'profile'>
  ): Promise<SecureFetchResponse> {
    this.signal?.throwIfAborted()
    const validation = await validateUrlWithDNS(url, paramName, 'configuredEndpoint')
    this.signal?.throwIfAborted()
    if (!validation.isValid) {
      throw new SharePointGraphError(validation.error || `Invalid ${paramName}`, 400)
    }
    return secureFetchWithPinnedIP(url, validation.resolvedIP, {
      ...options,
      profile: 'configuredEndpoint',
      signal: this.signal,
    })
  }

  async getMetadata(driveId: string, itemId: string): Promise<SharePointDriveItemMetadata> {
    const url = driveItemUrl(driveId, itemId)
    const response = await this.pinnedFetch(url, 'metadataUrl', {
      headers: { Authorization: this.authorization },
    })
    if (!response.ok) {
      const data = await readJsonOrEmpty<GraphErrorBody>(
        response,
        'SharePoint metadata error response',
        this.signal
      )
      throw new SharePointGraphError(data.error?.message || 'Failed to get file metadata', 400)
    }
    return readJson<SharePointDriveItemMetadata>(
      response,
      'SharePoint metadata response',
      this.signal
    )
  }

  async download(driveId: string, itemId: string): Promise<Buffer> {
    const url = `${driveItemUrl(driveId, itemId)}/content`
    const response = await this.pinnedFetch(url, 'downloadUrl', {
      headers: { Authorization: this.authorization },
      stripAuthOnRedirect: true,
      maxResponseBytes: MAX_SHAREPOINT_DOWNLOAD_BYTES,
    })
    if (!response.ok) {
      const data = await readJsonOrEmpty<GraphErrorBody>(
        response,
        'SharePoint download error response',
        this.signal
      )
      throw new SharePointGraphError(data.error?.message || 'Failed to download file', 400)
    }
    return readResponseToBufferWithLimit(response, {
      maxBytes: MAX_SHAREPOINT_DOWNLOAD_BYTES,
      label: 'SharePoint file download',
      signal: this.signal,
    })
  }

  async upload(
    url: string,
    buffer: Buffer,
    contentType: string,
    label = 'uploadUrl'
  ): Promise<SharePointUploadResult> {
    this.signal?.throwIfAborted()
    const response = await secureFetchWithValidation(
      url,
      {
        profile: 'contentFetch',
        method: 'PUT',
        headers: {
          Authorization: this.authorization,
          'Content-Type': contentType,
        },
        body: buffer,
        signal: this.signal,
      },
      label
    )
    const data = response.ok
      ? await readJson<SharePointUploadedItem>(
          response,
          `SharePoint ${label} response`,
          this.signal
        )
      : await readJsonOrEmpty<GraphErrorBody>(
          response,
          `SharePoint ${label} error response`,
          this.signal
        )
    return { ok: response.ok, status: response.status, data }
  }

  /**
   * Opens an upload session that replaces an existing file at the path, matching the simple
   * upload's net behavior (a session defaults to `fail` on a name conflict; a PUT to a path
   * replaces). `sessionUrl` is the `…:/createUploadSession` form of the upload path.
   */
  async createUploadSession(sessionUrl: string): Promise<string> {
    const response = await this.pinnedFetch(sessionUrl, 'uploadSessionUrl', {
      method: 'POST',
      headers: { Authorization: this.authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } }),
    })
    if (!response.ok) {
      const data = await readJsonOrEmpty<GraphErrorBody>(
        response,
        'SharePoint upload session error response',
        this.signal
      )
      throw new SharePointGraphError(
        data.error?.message || 'Failed to start upload session',
        response.status
      )
    }
    const { uploadUrl } = await readJson<{ uploadUrl?: string }>(
      response,
      'SharePoint upload session response',
      this.signal
    )
    if (!uploadUrl) {
      throw new SharePointGraphError('Microsoft Graph did not return an upload URL', 502)
    }
    return uploadUrl
  }

  /**
   * Sends one byte range to a session's upload URL, retrying throttling and server errors.
   * The URL is preauthenticated and comes from a Graph response, so it carries no bearer token
   * (Graph documents that one can fail the request) and is judged as content.
   */
  async uploadFragment(
    uploadUrl: string,
    fragment: Buffer,
    start: number,
    totalBytes: number
  ): Promise<SharePointUploadResult> {
    const end = start + fragment.length - 1
    for (let attempt = 1; ; attempt++) {
      this.signal?.throwIfAborted()
      const response = await secureFetchWithValidation(
        uploadUrl,
        {
          profile: 'contentFetch',
          method: 'PUT',
          headers: {
            'Content-Length': String(fragment.length),
            'Content-Range': `bytes ${start}-${end}/${totalBytes}`,
          },
          body: fragment,
          signal: this.signal,
        },
        'uploadSessionUrl'
      )
      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt < MAX_FRAGMENT_ATTEMPTS) {
        await readJsonOrEmpty<GraphErrorBody>(response, 'SharePoint fragment retry', this.signal)
        await sleep(
          backoffWithJitter(attempt, parseRetryAfter(response.headers.get('retry-after')))
        )
        continue
      }
      const data = response.ok
        ? await readJson<SharePointUploadedItem>(
            response,
            'SharePoint upload session response',
            this.signal
          )
        : await readJsonOrEmpty<GraphErrorBody>(
            response,
            'SharePoint upload session error response',
            this.signal
          )
      // The final fragment commits the file, and its stored item can't be recovered from the session.
      const isFinalFragment = end === totalBytes - 1
      if (
        response.status === 416 &&
        attempt > 1 &&
        !isFinalFragment &&
        (await this.fragmentStored(uploadUrl, end))
      ) {
        return { ok: true, status: 202, data: {} }
      }
      return { ok: response.ok, status: response.status, data }
    }
  }

  /**
   * Whether the session already holds every byte through `end`. A retried fragment that Graph
   * stored before failing the first attempt comes back 416; the session status says so.
   */
  private async fragmentStored(uploadUrl: string, end: number): Promise<boolean> {
    const response = await secureFetchWithValidation(
      uploadUrl,
      { profile: 'contentFetch', method: 'GET', signal: this.signal },
      'uploadSessionUrl'
    )
    const status = await readJsonOrEmpty<{ nextExpectedRanges?: unknown }>(
      response,
      'SharePoint upload session status',
      this.signal
    )
    if (!response.ok || !Array.isArray(status.nextExpectedRanges)) return false
    const next = status.nextExpectedRanges[0]
    if (typeof next !== 'string') return false
    const nextStart = Number.parseInt(next.split('-')[0], 10)
    return Number.isFinite(nextStart) && nextStart > end
  }

  /** Best-effort cancel so an abandoned session does not hold a partial file. */
  async cancelUploadSession(uploadUrl: string): Promise<void> {
    try {
      const response = await secureFetchWithValidation(
        uploadUrl,
        { profile: 'contentFetch', method: 'DELETE' },
        'uploadSessionUrl'
      )
      await readJsonOrEmpty<GraphErrorBody>(response, 'SharePoint cancel upload session')
    } catch {}
  }

  static errorMessage(result: SharePointUploadResult, fallback: string): string {
    return graphErrorMessage(result.data, fallback)
  }
}
