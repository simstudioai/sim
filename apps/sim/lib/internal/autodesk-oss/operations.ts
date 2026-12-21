import { createLogger } from '@sim/logger'
import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { getErrorMessage } from '@sim/utils/errors'
import { toArray, toRecord } from '@sim/utils/object'
import { assertKnownSizeWithinLimit, isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  autodeskJsonRequest,
  AutodeskOperationError,
  readStorageDownload,
  storageRequest,
} from '@/lib/internal/autodesk-oss/client'
import type {
  AutodeskOssDownloadInput,
  AutodeskOssUploadInput,
} from '@/lib/internal/autodesk-oss/schema'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processSingleFileToUserFile } from '@/lib/uploads/utils/file'
import { parseRawFileInput } from '@/lib/uploads/utils/file-schemas'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { UserFile } from '@/executor/types'
import { autodeskHeaders } from '@/tools/autodesk/shared'
import type { AutodeskOssObject } from '@/tools/autodesk_oss/types'
import { bucketKeySegment, mapObject, ossObjectUrl } from '@/tools/autodesk_oss/utils'

const logger = createLogger('AutodeskOssOperations')

/** Signed S3 URLs only need to outlive one in-process transfer. */
const SIGNED_URL_MINUTES = 10
/** Statuses of a signed S3 download that come with a single `url` to fetch. */
const DOWNLOADABLE_STATUSES = new Set(['complete', 'fallback'])

interface AutodeskOssOperationContext {
  userId?: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

/** Runs a bucket or object key check, turning its message into a 400 instead of a 500. */
function validatedKeys<T>(check: () => T): T {
  try {
    return check()
  } catch (error) {
    throw new AutodeskOperationError(getErrorMessage(error, 'Invalid bucket or object key'), 400)
  }
}

/** The Sim file to upload, resolved and access-checked but not yet read. */
async function resolveUploadFile(
  input: AutodeskOssUploadInput,
  context: AutodeskOssOperationContext
): Promise<UserFile> {
  const file = parseRawFileInput(input.file)
  if (!file) throw new AutodeskOperationError('A file to upload is required', 400)
  if (!context.userId) throw new AutodeskOperationError('Authentication required', 401)
  let userFile: UserFile
  try {
    userFile = processSingleFileToUserFile(file, context.requestId, logger)
  } catch (error) {
    throw new AutodeskOperationError(getErrorMessage(error, 'Invalid file input'), 400)
  }
  const denied = await assertToolFileAccess(
    userFile.key,
    { userId: context.userId, workspaceId: context.workspaceId },
    context.requestId,
    logger
  )
  context.signal?.throwIfAborted()
  if (denied) throw new AutodeskOperationError('File not found', denied.status)
  return userFile
}

async function readUploadFile(userFile: UserFile, context: AutodeskOssOperationContext) {
  try {
    const downloaded = await downloadServableFileFromStorage(userFile, context.requestId, logger, {
      reader: context.fileReader,
      maxBytes: MAX_FILE_SIZE,
      signal: context.signal,
    })
    return {
      buffer: downloaded.buffer,
      name: userFile.name,
      contentType: downloaded.contentType || userFile.type || 'application/octet-stream',
    }
  } catch (error) {
    context.signal?.throwIfAborted()
    if (isDocNotReadyError(error)) throw new AutodeskOperationError(docNotReadyMessage(), 409)
    if (isPayloadSizeLimitError(error)) {
      throw new AutodeskOperationError(
        `File exceeds the ${MAX_FILE_SIZE / (1024 * 1024)} MB upload limit`,
        413
      )
    }
    throw new AutodeskOperationError(getErrorMessage(error, 'Failed to read the file'), 500)
  }
}

/**
 * Uploads a Sim file to an OSS bucket with the signed S3 flow: request a signed upload URL, PUT
 * the bytes straight to S3, then complete the upload so OSS registers the object.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/reference/http/buckets-:bucketKey-objects-:objectKey-signeds3upload-GET/
 */
export async function uploadAutodeskOssObject(
  input: AutodeskOssUploadInput,
  context: AutodeskOssOperationContext
): Promise<{ success: true; output: AutodeskOssObject }> {
  context.signal?.throwIfAborted()
  validatedKeys(() => bucketKeySegment(input.bucketKey))
  const userFile = await resolveUploadFile(input, context)
  const objectKey = input.objectKey?.trim() || userFile.name
  const completeUrl = validatedKeys(() =>
    ossObjectUrl(input.bucketKey, objectKey, '/signeds3upload')
  )
  const file = await readUploadFile(userFile, context)
  const signedUploadUrl = new URL(completeUrl)
  signedUploadUrl.searchParams.set('minutesExpiration', String(SIGNED_URL_MINUTES))

  const signed = await autodeskJsonRequest(
    signedUploadUrl.toString(),
    {
      method: 'GET',
      headers: autodeskHeaders({ accessToken: input.accessToken, regionHeader: false }),
    },
    { label: 'Autodesk signed upload URL', signal: context.signal }
  )
  const signedData = toRecord(signed.data)
  const uploadKey = toStringOrNull(signedData.uploadKey)
  const [uploadUrl] = toArray<unknown>(signedData.urls)
  if (!uploadKey || typeof uploadUrl !== 'string') {
    throw new AutodeskOperationError('Autodesk did not return a signed upload URL', 502)
  }

  const putResponse = await storageRequest(
    uploadUrl,
    { method: 'PUT', body: file.buffer, maxResponseBytes: 64 * 1024 },
    'signed upload URL',
    context.signal
  )
  if (!putResponse.ok) {
    await putResponse.body?.cancel()
    throw new AutodeskOperationError(
      `Uploading the file to storage failed with HTTP ${putResponse.status}`,
      502
    )
  }
  await putResponse.body?.cancel()

  const completed = await autodeskJsonRequest(
    completeUrl,
    {
      method: 'POST',
      headers: {
        ...autodeskHeaders({
          accessToken: input.accessToken,
          regionHeader: false,
          contentType: 'application/json',
        }),
        'x-ads-meta-Content-Type': file.contentType,
      },
      body: JSON.stringify({ uploadKey }),
    },
    { label: 'Autodesk complete upload', signal: context.signal }
  )
  return { success: true, output: mapObject(completed.data) }
}

function lastKeySegment(objectKey: string): string {
  const segments = objectKey.split('/').filter(Boolean)
  return segments[segments.length - 1] || 'download'
}

/**
 * Downloads an OSS object into a Sim file: request a signed S3 download URL (with the OSS
 * fallback, so a multipart object still comes back as one URL), then fetch it with no APS token.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/reference/http/buckets-:bucketKey-objects-:objectKey-signeds3download-GET/
 */
export async function downloadAutodeskOssObject(
  input: AutodeskOssDownloadInput,
  context: AutodeskOssOperationContext
): Promise<InternalToolFileResult> {
  context.signal?.throwIfAborted()
  const signedDownloadUrl = new URL(
    validatedKeys(() => ossObjectUrl(input.bucketKey, input.objectKey, '/signeds3download'))
  )
  signedDownloadUrl.searchParams.set('public-resource-fallback', 'true')
  signedDownloadUrl.searchParams.set('minutesExpiration', String(SIGNED_URL_MINUTES))

  const signed = await autodeskJsonRequest(
    signedDownloadUrl.toString(),
    {
      method: 'GET',
      headers: autodeskHeaders({ accessToken: input.accessToken, regionHeader: false }),
    },
    { label: 'Autodesk signed download URL', signal: context.signal }
  )
  const data = toRecord(signed.data)
  const status = toStringOrNull(data.status)
  const url = toStringOrNull(data.url)
  if (!status || !DOWNLOADABLE_STATUSES.has(status) || !url) {
    throw new AutodeskOperationError(
      `Autodesk could not provide a download URL for this object (status: ${status ?? 'unknown'})`,
      502
    )
  }
  const size = toNumberOrNull(data.size)
  try {
    if (size !== null) assertKnownSizeWithinLimit(size, MAX_FILE_SIZE, 'Autodesk object')
  } catch {
    throw new AutodeskOperationError(
      `Object is ${size} bytes, over the ${MAX_FILE_SIZE / (1024 * 1024)} MB download limit`,
      413
    )
  }

  const response = await storageRequest(
    url,
    { method: 'GET', maxResponseBytes: MAX_FILE_SIZE },
    'signed download URL',
    context.signal
  )
  const buffer = await readStorageDownload(response, {
    maxBytes: MAX_FILE_SIZE,
    label: 'Autodesk object download',
    signal: context.signal,
  })
  const sha1 = toStringOrNull(data.sha1)
  return createInternalToolFileResult(
    {
      buffer,
      name: input.fileName?.trim() || lastKeySegment(input.objectKey),
      mimeType: response.headers.get('content-type') || 'application/octet-stream',
    },
    (file) => ({ success: true, output: { file, size: size ?? buffer.length, sha1 } })
  )
}
