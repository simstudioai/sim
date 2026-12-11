import type { Readable } from 'node:stream'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  MAX_SHAREPOINT_DOWNLOAD_BYTES,
  SharePointClient,
  SharePointGraphError,
  type SharePointUploadedItem,
  type SharePointUploadResult,
  UPLOAD_SESSION_FRAGMENT_BYTES,
} from '@/lib/internal/sharepoint/client'
import type {
  SharePointDownloadFileInput,
  SharePointUploadFileInput,
} from '@/lib/internal/sharepoint/schema'
import { createInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import type { InternalToolOperationResult } from '@/lib/internal/tool-operations/types'
import { isExecutionFile } from '@/lib/uploads/contexts/execution/utils'
import { downloadFileStream, headObject } from '@/lib/uploads/core/storage-service'
import { MAX_WORKSPACE_FILE_SIZE, type StorageContext } from '@/lib/uploads/shared/types'
import {
  formatFileSize,
  needsRenderedArtifact,
  processFilesToUserFiles,
  resolveTrustedFileContext,
} from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { docNotReadyResponse } from '@/lib/uploads/utils/servable-file-response'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { UserFile } from '@/executor/types'
import type { SharepointSkippedFile, SharepointUploadError } from '@/tools/sharepoint/types'
import { graphPathSegment } from '@/tools/sharepoint/utils'
import { assertNoDotPathSegments } from '@/tools/url-path'

const logger = createLogger('SharePointOperations')
/** Graph's limit for a single-request (simple) upload. Larger files go through an upload session. */
const MAX_SIMPLE_UPLOAD_BYTES = 250 * 1024 * 1024
/** Nothing larger can be stored in Sim, so nothing larger can be streamed out of it. */
const MAX_SESSION_UPLOAD_BYTES = MAX_WORKSPACE_FILE_SIZE

export interface SharePointOperationContext {
  userId: string
  requestId: string
  signal?: AbortSignal
}

function failureResponse(
  error: string,
  status: number,
  output?: Record<string, unknown>
): Response {
  return Response.json({ success: false, error, ...(output ? { output } : {}) }, { status })
}

function uploadedFile(data: SharePointUploadedItem): SharePointUploadedItem {
  return {
    id: data.id,
    name: data.name,
    webUrl: data.webUrl,
    size: data.size,
    createdDateTime: data.createdDateTime,
    lastModifiedDateTime: data.lastModifiedDateTime,
  }
}

export async function executeSharePointDownloadFile(
  input: SharePointDownloadFileInput,
  context: SharePointOperationContext
): Promise<InternalToolOperationResult> {
  context.signal?.throwIfAborted()
  try {
    const client = new SharePointClient(input.accessToken, context.signal)
    const metadata = await client.getMetadata(input.driveId, input.itemId)
    if (metadata.folder && !metadata.file) {
      return failureResponse(
        `Cannot download folder "${metadata.name}". Please select a file instead.`,
        400
      )
    }
    if (typeof metadata.size === 'number' && metadata.size > MAX_SHAREPOINT_DOWNLOAD_BYTES) {
      return failureResponse(
        `File "${metadata.name}" is ${formatFileSize(metadata.size)}; Download File supports files up to ${formatFileSize(MAX_SHAREPOINT_DOWNLOAD_BYTES)}. Use Create Sharing Link to share larger files instead.`,
        413
      )
    }
    const mimeType = metadata.file?.mimeType || 'application/octet-stream'
    const buffer = await client.download(input.driveId, input.itemId)
    context.signal?.throwIfAborted()
    return createInternalToolFileResult(
      { buffer, name: input.fileName || metadata.name || 'download', mimeType },
      (file) => ({ success: true, output: { file } })
    )
  } catch (error) {
    context.signal?.throwIfAborted()
    if (error instanceof SharePointGraphError) {
      return failureResponse(error.message, error.status)
    }
    if (isPayloadSizeLimitError(error)) {
      return failureResponse(
        `Download File supports files up to ${formatFileSize(MAX_SHAREPOINT_DOWNLOAD_BYTES)}`,
        413
      )
    }
    logger.error('Error downloading SharePoint file', {
      error: getErrorMessage(error),
      requestId: context.requestId,
    })
    return failureResponse(getErrorMessage(error, 'Unknown error occurred'), 500)
  }
}

function buildUploadUrl(input: SharePointUploadFileInput, fileName: string): UploadUrls {
  const folderPath = input.folderPath?.trim() || ''
  const normalizedPath = folderPath.startsWith('/') ? folderPath : `/${folderPath}`
  const cleanPath = normalizedPath.endsWith('/') ? normalizedPath.slice(0, -1) : normalizedPath
  // Drop "." folder segments (the URL parser would collapse them); ".." is rejected below
  const uploadPath = (folderPath ? `${cleanPath}/${fileName}` : `/${fileName}`)
    .split('/')
    .filter((segment, index, segments) => segment !== '.' || index === segments.length - 1)
    .join('/')
  if (uploadPath.split('/').some((segment) => segment.trim() === '.' || segment.trim() === '..')) {
    throw new Error('Upload path cannot contain "." or ".." segments')
  }
  const encodedPath = uploadPath
    .split('/')
    .map((segment) => (segment ? encodeURIComponent(segment) : ''))
    .join('/')
  const driveId = input.driveId?.trim()
  const siteId = input.siteId.trim() || 'root'
  const itemPath = driveId
    ? `https://graph.microsoft.com/v1.0/drives/${graphPathSegment(driveId, 'driveId')}/root:${encodedPath}`
    : `https://graph.microsoft.com/v1.0/sites/${graphPathSegment(siteId, 'siteId')}/drive/root:${encodedPath}`
  const url = `${itemPath}:/content`
  assertNoDotPathSegments(url)
  return {
    url,
    replaceUrl: `${url}?@microsoft.graph.conflictBehavior=replace`,
    sessionUrl: `${itemPath}:/createUploadSession`,
  }
}

interface UploadUrls {
  url: string
  replaceUrl: string
  sessionUrl: string
}

interface StorageLocation {
  key: string
  context: StorageContext
}

/** The storage location of a file's own bytes, as the buffered download reads them. */
function storageLocation(userFile: UserFile): StorageLocation {
  if (!userFile.key) throw new Error('File has no key - cannot upload')
  return {
    key: userFile.key,
    context: isExecutionFile(userFile)
      ? 'execution'
      : resolveTrustedFileContext(userFile.key, userFile.context),
  }
}

/**
 * Streams a stored file into a Graph upload session one fragment at a time, so memory stays at
 * one fragment however large the file is. The session is cancelled if any part fails.
 */
async function uploadThroughSession(
  client: SharePointClient,
  sessionUrl: string,
  location: StorageLocation,
  totalBytes: number,
  signal?: AbortSignal
): Promise<SharePointUploadResult> {
  const uploadUrl = await client.createUploadSession(sessionUrl)
  let stream: Readable | undefined
  let completed = false
  try {
    stream = await downloadFileStream(location)
    const pending: Buffer[] = []
    let pendingBytes = 0
    let offset = 0
    const send = async (fragment: Buffer): Promise<SharePointUploadResult> => {
      const sent = await client.uploadFragment(uploadUrl, fragment, offset, totalBytes)
      offset += fragment.length
      return sent
    }
    const changedSize = () => new Error('File changed size while it was being uploaded')
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      const bytes = Buffer.from(chunk as Uint8Array)
      pending.push(bytes)
      pendingBytes += bytes.length
      if (pendingBytes < UPLOAD_SESSION_FRAGMENT_BYTES) continue
      let buffered = Buffer.concat(pending, pendingBytes)
      pending.length = 0
      // The fragment that completes the file is held until the stream has ended and its size
      // matched: Graph commits the file on that fragment, and a cancel cannot undo it.
      while (
        buffered.length >= UPLOAD_SESSION_FRAGMENT_BYTES &&
        offset + UPLOAD_SESSION_FRAGMENT_BYTES < totalBytes
      ) {
        const result = await send(buffered.subarray(0, UPLOAD_SESSION_FRAGMENT_BYTES))
        if (!result.ok) return result
        buffered = buffered.subarray(UPLOAD_SESSION_FRAGMENT_BYTES)
      }
      if (offset + buffered.length > totalBytes) throw changedSize()
      pending.push(buffered)
      pendingBytes = buffered.length
    }
    if (offset + pendingBytes !== totalBytes) throw changedSize()
    const result = await send(Buffer.concat(pending, pendingBytes))
    if (!result.ok) return result
    completed = true
    return result
  } finally {
    stream?.destroy()
    if (!completed) await client.cancelUploadSession(uploadUrl)
  }
}

/**
 * Whether the bytes to upload may be rendered from a stored generation source (a generated
 * document or a Sim page). Those bytes exist only in memory, so they cannot be streamed.
 */
function rendersInMemory(userFile: UserFile): boolean {
  return (
    needsRenderedArtifact(userFile.type, userFile.name) ||
    userFile.type === SIM_PAGE_CONTENT_TYPE ||
    userFile.name.toLowerCase().endsWith('.html')
  )
}

type LargeUploadOutcome =
  | { kind: 'uploaded'; item: SharePointUploadedItem }
  | { kind: 'skipped'; skipped: SharepointSkippedFile }
  | { kind: 'failed'; error: SharepointUploadError }

/** Uploads a file over the simple-upload limit by streaming it through an upload session. */
async function uploadLargeFile(
  client: SharePointClient,
  sessionUrl: string,
  userFile: UserFile,
  fileName: string,
  signal?: AbortSignal
): Promise<LargeUploadOutcome> {
  try {
    const location = storageLocation(userFile)
    // Provider metadata is authoritative; the declared size is only a fallback.
    const size = (await headObject(location.key, location.context))?.size ?? userFile.size
    if (size > MAX_SESSION_UPLOAD_BYTES) {
      return {
        kind: 'skipped',
        skipped: {
          name: fileName,
          size,
          limit: MAX_SESSION_UPLOAD_BYTES,
          reason: 'File exceeds the 5 GB limit for files stored in Sim',
        },
      }
    }
    const result = await uploadThroughSession(client, sessionUrl, location, size, signal)
    if (result.ok)
      return { kind: 'uploaded', item: uploadedFile(result.data as SharePointUploadedItem) }
    return {
      kind: 'failed',
      error: {
        name: fileName,
        status: result.status,
        error: SharePointClient.errorMessage(result, `Failed to upload file: ${fileName}`),
      },
    }
  } catch (error) {
    signal?.throwIfAborted()
    return {
      kind: 'failed',
      error: {
        name: fileName,
        status: error instanceof SharePointGraphError ? error.status : 500,
        error: getErrorMessage(error, `Failed to upload file: ${fileName}`),
      },
    }
  }
}

export async function executeSharePointUploadFile(
  input: SharePointUploadFileInput,
  context: SharePointOperationContext
): Promise<Response> {
  context.signal?.throwIfAborted()
  if (!input.files?.length) {
    return failureResponse('At least one file is required for upload', 400)
  }
  const userFiles = processFilesToUserFiles(input.files, context.requestId, logger)
  if (userFiles.length === 0) return failureResponse('No valid files to upload', 400)

  try {
    buildUploadUrl(input, input.fileName || userFiles[0]?.name || 'file')
  } catch (error) {
    return failureResponse(getErrorMessage(error, 'Invalid upload path'), 400)
  }

  const client = new SharePointClient(input.accessToken, context.signal)
  const uploadedFiles: SharePointUploadedItem[] = []
  const skippedFiles: SharepointSkippedFile[] = []
  const errors: SharepointUploadError[] = []

  try {
    for (const userFile of userFiles) {
      context.signal?.throwIfAborted()
      const denied = await assertToolFileAccess(
        userFile.key,
        context.userId,
        context.requestId,
        logger
      )
      context.signal?.throwIfAborted()
      if (denied) return denied

      const fileName = input.fileName || userFile.name
      let uploadUrls: UploadUrls
      try {
        uploadUrls = buildUploadUrl(input, fileName)
      } catch (error) {
        errors.push({
          name: fileName,
          status: 400,
          error: getErrorMessage(error, 'Invalid upload path'),
        })
        continue
      }
      const { url, replaceUrl, sessionUrl } = uploadUrls
      const recordLargeUpload = async () => {
        const outcome = await uploadLargeFile(
          client,
          sessionUrl,
          userFile,
          fileName,
          context.signal
        )
        if (outcome.kind === 'uploaded') uploadedFiles.push(outcome.item)
        else if (outcome.kind === 'skipped') skippedFiles.push(outcome.skipped)
        else errors.push(outcome.error)
      }
      const streamable = !rendersInMemory(userFile)

      if (streamable && userFile.size > MAX_SIMPLE_UPLOAD_BYTES) {
        await recordLargeUpload()
        continue
      }

      let buffer: Buffer
      let downloadedContentType = ''
      try {
        const result = await downloadServableFileFromStorage(userFile, context.requestId, logger, {
          maxBytes: MAX_SIMPLE_UPLOAD_BYTES,
          signal: context.signal,
        })
        buffer = result.buffer
        downloadedContentType = result.contentType
      } catch (error) {
        context.signal?.throwIfAborted()
        const notReady = docNotReadyResponse(error)
        if (notReady) return notReady
        if (isPayloadSizeLimitError(error)) {
          if (streamable) {
            await recordLargeUpload()
          } else {
            skippedFiles.push({
              name: fileName,
              size: error.observedBytes ?? userFile.size,
              limit: MAX_SIMPLE_UPLOAD_BYTES,
              reason: 'Rendered document exceeds the 250 MB upload limit',
            })
          }
          continue
        }
        throw error
      }

      const contentType = downloadedContentType || userFile.type || 'application/octet-stream'
      const uploadResult = await client.upload(url, buffer, contentType)
      if (!uploadResult.ok) {
        if (uploadResult.status === 409) {
          const replaceResult = await client.upload(replaceUrl, buffer, contentType, 'replaceUrl')
          if (!replaceResult.ok) {
            errors.push({
              name: fileName,
              status: replaceResult.status,
              error: SharePointClient.errorMessage(
                replaceResult,
                `Failed to replace file: ${fileName}`
              ),
            })
            continue
          }
          uploadedFiles.push(uploadedFile(replaceResult.data as SharePointUploadedItem))
          continue
        }
        errors.push({
          name: fileName,
          status: uploadResult.status,
          error: SharePointClient.errorMessage(uploadResult, `Failed to upload file: ${fileName}`),
        })
        continue
      }
      uploadedFiles.push(uploadedFile(uploadResult.data as SharePointUploadedItem))
    }

    const output = {
      uploadedFiles,
      fileCount: uploadedFiles.length,
      skippedFiles,
      skippedCount: skippedFiles.length,
      errors,
    }
    if (uploadedFiles.length === 0) {
      return failureResponse('No files were uploaded successfully', 200, output)
    }
    return Response.json({ success: true, output })
  } catch (error) {
    context.signal?.throwIfAborted()
    logger.error('Error uploading files to SharePoint', {
      error: getErrorMessage(error),
      requestId: context.requestId,
    })
    return failureResponse(getErrorMessage(error, 'Unknown error occurred'), 500)
  }
}
