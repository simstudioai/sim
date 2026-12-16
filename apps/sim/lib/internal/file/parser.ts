import { createReadStream } from 'node:fs'
import { Buffer, isUtf8 } from 'buffer'
import { createHash } from 'crypto'
import fsPromises from 'fs/promises'
import path from 'path'
import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { omit } from '@sim/utils/object'
import binaryExtensionsList from 'binary-extensions'
import type { ContractBody } from '@/lib/api/contracts'
import type { fileParseContract } from '@/lib/api/contracts/storage-transfer'
import { recordStorageKeyUse } from '@/lib/content-use/record'
import { sanitizeUrlForLog } from '@/lib/core/utils/logging'
import {
  assertKnownSizeWithinLimit,
  isPayloadSizeLimitError,
  readNodeStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { resolveStoredFileProvenanceSource } from '@/lib/execution/payloads/file-secret-provenance'
import {
  assertUserFileContentAccess,
  type ExecutionMaterializationContext,
} from '@/lib/execution/payloads/materialization.server'
import {
  RESOLVED_SECRET_PROVENANCE_METADATA_V1,
  requestsPrivateToolMetadata,
} from '@/lib/execution/private-tool-metadata'
import { isSupportedFileType, parseBuffer } from '@/lib/file-parsers'
import { isFileParserError } from '@/lib/file-parsers/errors'
import {
  type FileContentProvenanceSource,
  fileContentJsonResponse,
  getFileContentProvenance,
} from '@/lib/internal/file/operations'
import { isUsingCloudStorage, StorageService } from '@/lib/uploads'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution'
import {
  getBoundWorkspaceFileSecretProvenance,
  type WorkspaceFileSecretProvenance,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { UPLOAD_DIR_SERVER } from '@/lib/uploads/core/setup.server'
import { isWorkspaceScopedContext } from '@/lib/uploads/shared/types'
import {
  ExternalUrlValidationError,
  fetchExternalUrl,
} from '@/lib/uploads/utils/fetch-external-url.server'
import {
  extractCleanFilename,
  extractStorageKey,
  extractWorkspaceIdFromExecutionKey,
  getMimeTypeFromExtension,
  getViewerUrl,
  inferContextFromKey,
  isInternalFileUrl,
} from '@/lib/uploads/utils/file'
import { readWorkspaceFileNameByKey } from '@/lib/workspace-files/application/read-workspace-file-name-by-key'
import type { UserFile } from '@/executor/types'
import '@/lib/uploads/core/setup.server'

const logger = createLogger('FilesParseAPI')

const MAX_DOWNLOAD_SIZE_BYTES = 100 * 1024 * 1024 // 100 MB
const DOWNLOAD_TIMEOUT_MS = 30000 // 30 seconds
const MAX_FILE_REFERENCE_LENGTH = 4096
const MAX_MULTI_FILE_PARSE_OUTPUT_BYTES = 5 * 1024 * 1024
const BINARY_EXTENSIONS = new Set<string>(binaryExtensionsList)

function isLikelyTextBuffer(fileBuffer: Buffer): boolean {
  return isUtf8(fileBuffer) && !fileBuffer.includes(0)
}

interface ExecutionContext {
  workspaceId: string
  workflowId: string
  executionId: string
}

export type FileParserOperationInput = ContractBody<typeof fileParseContract>

export interface FileParserOperationContext {
  principal: Principal
  workspaceId: string
  workflowId: string
  executionId?: string
  attributedUserId: string
  fileAccessUserId?: string
  largeValueExecutionIds?: string[]
  fileKeys?: string[]
  allowLargeValueWorkflowScope?: boolean
  requestId?: string
  headers?: Headers
  signal?: AbortSignal
}

type FileReadAccessContext = ExecutionMaterializationContext & {
  principal: Principal
  workspaceId: string
  workflowId: string
}

interface ParseResult {
  success: boolean
  content?: string
  error?: string
  filePath: string
  originalName?: string // Original filename from database (for workspace files)
  viewerUrl?: string | null // Viewer URL for the file if available
  userFile?: UserFile // UserFile object for the raw file
  /** Canonical lineage used only when presenting the private tool response. */
  provenanceSource?: FileContentProvenanceSource
  /** The stored object a successful parse read, recorded as used once the response is built. */
  storedSource?: { context: string; key: string }
  metadata?: {
    fileType: string
    size: number
    hash: string
    processingTime: number
  }
}

/** Parse result fields used in process only, never sent in a response. */
const PRIVATE_PARSE_FIELDS: (keyof ParseResult)[] = ['provenanceSource', 'storedSource']

function getContentBytes(content: unknown): number {
  return typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : 0
}

/** Keeps stored source lineage on byte-for-byte copies, including legacy absence. */
async function resolveParserFileProvenance(
  file: Pick<UserFile, 'key' | 'context'>,
  access: FileReadAccessContext,
  targetOwnerUserId: string
): Promise<{
  source?: FileContentProvenanceSource
  copyProvenance: WorkspaceFileSecretProvenance
}> {
  const source = await resolveStoredFileProvenanceSource(file, access)
  if (!source) return { copyProvenance: { status: 'unrecorded' } }
  const provenance = await getBoundWorkspaceFileSecretProvenance(
    access.workspaceId,
    source.identity
  )
  return {
    source,
    copyProvenance:
      provenance.status === 'exact' &&
      provenance.entries.length > 0 &&
      source.ownerUserId !== targetOwnerUserId
        ? { status: 'unknown' }
        : provenance,
  }
}

export async function executeFileParserOperation(
  input: FileParserOperationInput,
  context: FileParserOperationContext
): Promise<Response> {
  const startTime = Date.now()

  try {
    context.signal?.throwIfAborted()
    const { filePath, fileType, headers } = input
    if (input.workspaceId && input.workspaceId !== context.workspaceId) {
      return Response.json({ success: false, error: 'Workspace access denied' }, { status: 403 })
    }
    if (input.workflowId && input.workflowId !== context.workflowId) {
      return Response.json({ success: false, error: 'Workflow access denied' }, { status: 403 })
    }
    if (input.executionId && input.executionId !== context.executionId) {
      return Response.json({ success: false, error: 'Execution access denied' }, { status: 403 })
    }
    const { attributedUserId, workspaceId } = context
    const sources: FileContentProvenanceSource[] = []
    const storedSources: NonNullable<ParseResult['storedSource']>[] = []
    /** Only a response that returns parsed content records the stored files it read. */
    const recordStoredSources = (response: Response) => {
      if (response.ok)
        for (const source of storedSources) recordStorageKeyUse(source.context, source.key)
      return response
    }
    const includePrivateProvenance = Boolean(
      context.headers &&
        requestsPrivateToolMetadata(context.headers, RESOLVED_SECRET_PROVENANCE_METADATA_V1)
    )
    const contentResponse = async (body: Record<string, unknown>, init?: ResponseInit) =>
      fileContentJsonResponse(
        body,
        includePrivateProvenance,
        init,
        includePrivateProvenance
          ? await getFileContentProvenance(context.principal, workspaceId, sources, context.signal)
          : undefined
      )
    /** Returns the files parsed before the output limit, each of which is then used. */
    const partialResponse = async (results: unknown[]) => {
      const response = parsedOutputTooLargeResponse(results)
      return recordStoredSources(
        await contentResponse(await response.json(), { status: response.status })
      )
    }
    const fileReadAccess: FileReadAccessContext = {
      principal: context.principal,
      workspaceId,
      workflowId: context.workflowId,
      executionId: context.executionId,
      largeValueExecutionIds: context.largeValueExecutionIds,
      fileKeys: context.fileKeys,
      allowLargeValueWorkflowScope: context.allowLargeValueWorkflowScope,
      userId: context.fileAccessUserId,
      requestId: context.requestId,
    }

    if (!filePath || (typeof filePath === 'string' && filePath.trim() === '')) {
      return Response.json({ success: false, error: 'No file path provided' }, { status: 400 })
    }

    const executionContext: ExecutionContext | undefined = context.executionId
      ? { workspaceId, workflowId: context.workflowId, executionId: context.executionId }
      : undefined

    logger.info('File parse request received:', {
      filePath,
      fileType,
      workspaceId,
      userId: attributedUserId,
      hasExecutionContext: !!executionContext,
      hasHeaders: Boolean(headers && Object.keys(headers).length > 0),
    })

    if (Array.isArray(filePath)) {
      const results = []
      let totalOutputBytes = 0

      for (const singlePath of filePath) {
        context.signal?.throwIfAborted()
        if (!singlePath || (typeof singlePath === 'string' && singlePath.trim() === '')) {
          results.push({
            success: false,
            error: 'Empty file path in array',
            filePath: singlePath || '',
          })
          continue
        }

        const remainingOutputBytes = MAX_MULTI_FILE_PARSE_OUTPUT_BYTES - totalOutputBytes
        if (remainingOutputBytes <= 0) {
          return await partialResponse(results)
        }

        const result = await parseFileSingle(
          singlePath,
          fileType,
          workspaceId,
          attributedUserId,
          fileReadAccess,
          context.principal,
          executionContext,
          headers,
          context.signal,
          MAX_DOWNLOAD_SIZE_BYTES,
          remainingOutputBytes
        )
        if (result.metadata) {
          result.metadata.processingTime = Date.now() - startTime
        }

        if (result.success) {
          totalOutputBytes += getContentBytes(result.content)
          if (totalOutputBytes > MAX_MULTI_FILE_PARSE_OUTPUT_BYTES) {
            return await partialResponse(results)
          }
          if (result.provenanceSource) sources.push(result.provenanceSource)
          if (result.storedSource) storedSources.push(result.storedSource)

          const displayName =
            result.originalName || extractCleanFilename(result.filePath) || 'unknown'
          results.push({
            success: true,
            output: {
              content: result.content,
              name: displayName,
              fileType: result.metadata?.fileType || 'application/octet-stream',
              size: result.metadata?.size || 0,
              binary: false,
              file: result.userFile,
            },
            filePath: result.filePath,
            viewerUrl: result.viewerUrl,
          })
          continue
        }

        if (result.error?.startsWith('Parsed file output is too large')) {
          return await partialResponse(results)
        }

        results.push(omit(result, PRIVATE_PARSE_FIELDS))
      }

      return recordStoredSources(
        await contentResponse({
          success: true,
          results,
        })
      )
    }

    const result = await parseFileSingle(
      filePath,
      fileType,
      workspaceId,
      attributedUserId,
      fileReadAccess,
      context.principal,
      executionContext,
      headers,
      context.signal
    )

    if (result.metadata) {
      result.metadata.processingTime = Date.now() - startTime
    }

    if (result.success) {
      if (result.provenanceSource) sources.push(result.provenanceSource)
      if (result.storedSource) storedSources.push(result.storedSource)
      const displayName = result.originalName || extractCleanFilename(result.filePath) || 'unknown'
      return recordStoredSources(
        await contentResponse({
          success: true,
          output: {
            content: result.content,
            name: displayName,
            fileType: result.metadata?.fileType || 'application/octet-stream',
            size: result.metadata?.size || 0,
            binary: false,
            file: result.userFile,
          },
          filePath: result.filePath,
          viewerUrl: result.viewerUrl,
        })
      )
    }

    return Response.json(omit(result, PRIVATE_PARSE_FIELDS))
  } catch (error) {
    logger.error('Error in file parse API:', error)
    return Response.json(
      {
        success: false,
        error: getErrorMessage(error, 'Unknown error occurred'),
        filePath: '',
      },
      { status: 500 }
    )
  }
}

/**
 * Parse a single file and return its content
 */
async function parseFileSingle(
  filePath: string,
  fileType: string,
  workspaceId: string,
  attributedUserId: string,
  fileReadAccess: FileReadAccessContext,
  principal: Principal,
  executionContext?: ExecutionContext,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  maxDownloadBytes = MAX_DOWNLOAD_SIZE_BYTES,
  maxParsedOutputBytes?: number
): Promise<ParseResult> {
  logger.info('Parsing file:', filePath)

  if (!filePath || filePath.trim() === '') {
    return {
      success: false,
      error: 'Empty file path provided',
      filePath: filePath || '',
    }
  }

  const referenceValidation = validateFileReferenceShape(filePath)
  if (!referenceValidation.isValid) {
    return {
      success: false,
      error: referenceValidation.error || 'Invalid file reference',
      filePath,
    }
  }

  const pathValidation = validateFilePath(filePath)
  if (!pathValidation.isValid) {
    return {
      success: false,
      error: pathValidation.error || 'Invalid path',
      filePath,
    }
  }

  if (isInternalFileUrl(filePath)) {
    return handleCloudFile(
      filePath,
      fileType,
      attributedUserId,
      fileReadAccess,
      principal,
      workspaceId,
      executionContext,
      signal,
      maxDownloadBytes,
      maxParsedOutputBytes
    )
  }

  if (filePath.startsWith('http://') || filePath.startsWith('https://')) {
    return handleExternalUrl(
      filePath,
      fileType,
      workspaceId,
      attributedUserId,
      fileReadAccess,
      executionContext,
      headers,
      signal,
      maxDownloadBytes,
      maxParsedOutputBytes
    )
  }

  if (isUsingCloudStorage()) {
    return handleCloudFile(
      filePath,
      fileType,
      attributedUserId,
      fileReadAccess,
      principal,
      workspaceId,
      executionContext,
      signal,
      maxDownloadBytes,
      maxParsedOutputBytes
    )
  }

  return handleLocalFile(
    filePath,
    fileType,
    attributedUserId,
    fileReadAccess,
    executionContext,
    signal,
    maxDownloadBytes,
    maxParsedOutputBytes
  )
}

function validateFileReferenceShape(filePath: string): { isValid: boolean; error?: string } {
  const trimmed = filePath.trim()
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    isInternalFileUrl(trimmed)
  ) {
    return { isValid: true }
  }

  if (trimmed.startsWith('data:')) {
    return {
      isValid: false,
      error: 'File input must be a URL or uploaded file reference, not inline file content',
    }
  }

  if (filePath.length > MAX_FILE_REFERENCE_LENGTH) {
    return {
      isValid: false,
      error: 'File reference is too long; provide a file URL or upload the file instead',
    }
  }

  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(filePath)) {
    return {
      isValid: false,
      error:
        'File reference contains binary content; provide a file URL or upload the file instead',
    }
  }

  const newlineCount = filePath.match(/\r\n|\r|\n/g)?.length ?? 0
  if (newlineCount > 2) {
    return {
      isValid: false,
      error:
        'File reference looks like inline file content; provide a file URL or upload the file instead',
    }
  }

  return { isValid: true }
}

function parsedOutputTooLargeResponse(results?: unknown[]): Response {
  const hasPartialResults = Boolean(results && results.length > 0)
  return Response.json(
    {
      success: hasPartialResults,
      error: `Parsed file output is too large to return safely. Maximum combined parsed output is ${prettySize(
        MAX_MULTI_FILE_PARSE_OUTPUT_BYTES
      )}.`,
      ...(results && results.length > 0 ? { results } : {}),
    },
    { status: hasPartialResults ? 200 : 413 }
  )
}

function getParsedOutputTooLargeMessage(maxBytes: number): string {
  return `Parsed file output is too large to return safely. Maximum parsed output is ${prettySize(
    maxBytes
  )}.`
}

function assertParsedContentWithinLimit(content: string, maxBytes?: number): string {
  if (maxBytes !== undefined) {
    assertKnownSizeWithinLimit(Buffer.byteLength(content, 'utf8'), maxBytes, 'parsed file output')
  }
  return content
}

/**
 * Validate file path for security - prevents null byte injection and path traversal attacks.
 *
 * External URLs (`http`/`https`) are fetched over HTTP — with SSRF protection applied
 * downstream in `fetchExternalUrl` (DNS resolution + private/reserved IP blocking)
 * — and are never resolved against the filesystem, so `..`/`~` are legal URL content and must
 * not be rejected. Providers such as Slack routinely emit slugs containing a literal `...`.
 *
 * Internal file URLs (`/api/files/serve/...`) ARE resolved to storage keys and filesystem
 * paths via `extractStorageKey`, so they keep full traversal protection. The external
 * short-circuit explicitly excludes them: `parseFileSingle` routes anything matching
 * `isInternalFileUrl` to `handleCloudFile` (even an absolute `https://host/api/files/serve/...`),
 * so such inputs must stay subject to the `..`/`~` checks rather than being waved through as
 * external URLs. Only the leading-`/` "outside allowed directory" check is relaxed for them,
 * since that prefix is expected.
 */
function validateFilePath(filePath: string): { isValid: boolean; error?: string } {
  if (filePath.includes('\0')) {
    return { isValid: false, error: 'Invalid path: null byte detected' }
  }

  if (
    (filePath.startsWith('http://') || filePath.startsWith('https://')) &&
    !isInternalFileUrl(filePath)
  ) {
    return { isValid: true }
  }

  if (filePath.includes('..')) {
    return { isValid: false, error: 'Access denied: path traversal detected' }
  }

  if (filePath.includes('~')) {
    return { isValid: false, error: 'Invalid path: tilde character not allowed' }
  }

  if (filePath.startsWith('/') && !isInternalFileUrl(filePath)) {
    return { isValid: false, error: 'Path outside allowed directory' }
  }

  if (/^[A-Za-z]:\\/.test(filePath)) {
    return { isValid: false, error: 'Path outside allowed directory' }
  }

  return { isValid: true }
}

/**
 * Handle external URL.
 *
 * Always fetches the URL fresh — there is no filename-based dedup. Distinct URLs
 * commonly share a path tail (e.g. every Slack clipboard paste is `image.png`),
 * so keying a cache by filename returns stale bytes. The fetched bytes are never saved
 * to workspace Files; with an execution context they are kept as an execution file only.
 *
 * URLs for our workspace and execution storage resolve through the authorized canonical
 * read path, keeping stored provenance bound to the same bytes the parser reads.
 */
async function handleExternalUrl(
  url: string,
  fileType: string,
  workspaceId: string,
  userId: string,
  fileReadAccess: FileReadAccessContext,
  executionContext?: ExecutionContext,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  maxDownloadBytes = MAX_DOWNLOAD_SIZE_BYTES,
  maxParsedOutputBytes?: number
): Promise<ParseResult> {
  try {
    logger.info('Fetching external URL', { url: sanitizeUrlForLog(url) })

    const { getStorageConfig, S3_CONFIG, USE_S3_STORAGE, USE_BLOB_STORAGE, USE_GCS_STORAGE } =
      await import('@/lib/uploads/config')
    const parsedUrl = new URL(url)
    let ownedFileKey: string | undefined
    /** Workspace storage also holds mothership attachments. */
    for (const storageContext of ['execution', 'workspace'] as const) {
      const storageConfig = getStorageConfig(storageContext)
      if (USE_S3_STORAGE && storageConfig.bucket) {
        const endpointHost = S3_CONFIG.endpoint ? new URL(S3_CONFIG.endpoint).host : undefined
        const bucketHostPrefix = `${storageConfig.bucket}.`
        const storageHost = parsedUrl.host.startsWith(bucketHostPrefix)
          ? parsedUrl.host.slice(bucketHostPrefix.length)
          : parsedUrl.host
        const matchesStorageHost = endpointHost
          ? storageHost === endpointHost
          : /^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(storageHost)
        const bucketInHost = matchesStorageHost && parsedUrl.host.startsWith(bucketHostPrefix)
        const bucketInPath =
          matchesStorageHost && parsedUrl.pathname.startsWith(`/${storageConfig.bucket}/`)
        if (bucketInHost || bucketInPath) {
          ownedFileKey = decodeURIComponent(
            bucketInHost
              ? parsedUrl.pathname.slice(1)
              : parsedUrl.pathname.slice(storageConfig.bucket.length + 2)
          )
        }
      } else if (USE_BLOB_STORAGE && storageConfig.containerName) {
        const { getBlobServiceClient } = await import('@/lib/uploads/providers/blob/client')
        const client = await getBlobServiceClient()
        const containerUrl = new URL(client.getContainerClient(storageConfig.containerName).url)
        const prefix = `${containerUrl.pathname.replace(/\/$/, '')}/`
        if (parsedUrl.origin === containerUrl.origin && parsedUrl.pathname.startsWith(prefix)) {
          ownedFileKey = decodeURIComponent(parsedUrl.pathname.slice(prefix.length))
        }
      } else if (USE_GCS_STORAGE && storageConfig.bucket) {
        const bucketInHost = parsedUrl.hostname === `${storageConfig.bucket}.storage.googleapis.com`
        const bucketInPath =
          parsedUrl.hostname === 'storage.googleapis.com' &&
          parsedUrl.pathname.startsWith(`/${storageConfig.bucket}/`)
        if (bucketInHost || bucketInPath) {
          ownedFileKey = decodeURIComponent(
            bucketInHost
              ? parsedUrl.pathname.slice(1)
              : parsedUrl.pathname.slice(storageConfig.bucket.length + 2)
          )
        }
      }
      if (ownedFileKey) break
    }

    /** Read owned storage through its authorized, canonical bytes and provenance together. */
    if (ownedFileKey) {
      return handleCloudFile(
        ownedFileKey,
        fileType,
        userId,
        fileReadAccess,
        fileReadAccess.principal,
        workspaceId,
        executionContext,
        signal,
        maxDownloadBytes,
        maxParsedOutputBytes
      )
    }

    const { filename, buffer, mimeType } = await fetchExternalUrl({
      url,
      headers,
      signal,
      maxDownloadBytes,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    })
    const extension = path.extname(filename).toLowerCase().substring(1)

    logger.info('Downloaded file from URL', {
      url: sanitizeUrlForLog(url),
      size: buffer.length,
    })

    let userFile: UserFile | undefined
    if (executionContext) {
      try {
        /**
         * External ingress carries no tracked Sim-secret contribution. Using a fetch credential
         * does not classify the response bytes as derived secret content.
         */
        userFile = await uploadExecutionFile(executionContext, buffer, filename, mimeType, userId, {
          status: 'exact',
          entries: [],
        })
        logger.info(`Stored file in execution storage: ${filename}`, { key: userFile.key })
      } catch (uploadError) {
        logger.warn('Failed to store file in execution storage:', uploadError)
      }
    }

    let parseResult: ParseResult
    if (extension === 'pdf') {
      parseResult = await handlePdfBuffer(
        buffer,
        filename,
        fileType,
        url,
        maxParsedOutputBytes,
        signal
      )
    } else if (extension === 'csv') {
      parseResult = await handleCsvBuffer(buffer, filename, fileType, url, maxParsedOutputBytes)
    } else if (isSupportedFileType(extension)) {
      parseResult = await handleGenericTextBuffer(
        buffer,
        filename,
        extension,
        fileType,
        url,
        maxParsedOutputBytes,
        signal
      )
    } else {
      parseResult = handleGenericBuffer(buffer, filename, extension, fileType, maxParsedOutputBytes)
    }

    // Attach userFile to the result
    if (userFile) {
      parseResult.userFile = userFile
    }

    return parseResult
  } catch (error) {
    signal?.throwIfAborted()
    logger.error(`Error handling external URL ${sanitizeUrlForLog(url)}:`, error)
    if (isPayloadSizeLimitError(error)) {
      logger.warn('Rejected oversized external file parse payload', {
        maxBytes: error.maxBytes,
        observedBytes: error.observedBytes,
        label: error.label,
        url: sanitizeUrlForLog(url),
      })
      return {
        success: false,
        error:
          error.label === 'parsed file output'
            ? getParsedOutputTooLargeMessage(error.maxBytes)
            : `File is too large to parse safely. Maximum supported download size is ${prettySize(
                error.maxBytes
              )}.`,
        filePath: url,
      }
    }

    if (error instanceof ExternalUrlValidationError) {
      logger.warn(`Blocked external URL request: ${error.message}`)
      return {
        success: false,
        error: error.message,
        filePath: url,
      }
    }

    return {
      success: false,
      error: `Error fetching URL: ${(error as Error).message}`,
      filePath: url,
    }
  }
}

/**
 * Handle file stored in cloud storage
 * If executionContext is provided and file is not already from execution storage,
 * copies the file to execution storage and returns UserFile
 */
async function handleCloudFile(
  filePath: string,
  fileType: string,
  attributedUserId: string,
  fileReadAccess: FileReadAccessContext,
  principal: Principal,
  workspaceId: string,
  executionContext?: ExecutionContext,
  signal?: AbortSignal,
  maxDownloadBytes = MAX_DOWNLOAD_SIZE_BYTES,
  maxParsedOutputBytes?: number
): Promise<ParseResult> {
  try {
    signal?.throwIfAborted()
    const cloudKey = extractStorageKey(filePath)

    logger.info('Extracted cloud key:', cloudKey)

    const context = inferContextFromKey(cloudKey)

    try {
      await assertUserFileContentAccess({ key: cloudKey, context }, fileReadAccess)
    } catch {
      logger.warn('Unauthorized cloud file parse attempt', { key: cloudKey, context })
      return {
        success: false,
        error: 'File not found',
        filePath,
      }
    }

    const sourceProvenance = await resolveParserFileProvenance(
      { key: cloudKey, context },
      fileReadAccess,
      attributedUserId
    )

    let originalFilename: string | undefined
    // Not filtered to `context = 'workspace'`: a chat attachment carries the same key
    // prefix and has an `originalName` worth recovering too, and without it the parse
    // result is labelled with the raw storage segment. Access was authorized above;
    // this only recovers a display name.
    if (isWorkspaceScopedContext(context)) {
      try {
        const { name } = await readWorkspaceFileNameByKey.execute({
          principal,
          input: { workspaceId, key: cloudKey },
        })
        if (name) {
          originalFilename = name
          logger.debug(`Found original filename for workspace file: ${originalFilename}`)
        }
      } catch (dbError) {
        logger.debug(`Failed to lookup original filename for ${cloudKey}:`, dbError)
      }
    }

    const fileBuffer = await StorageService.downloadFile({
      key: cloudKey,
      context,
      maxBytes: maxDownloadBytes,
    })
    signal?.throwIfAborted()
    logger.info(
      `Downloaded file from ${context} storage: ${cloudKey}, size: ${fileBuffer.length} bytes`
    )

    const filename = originalFilename || cloudKey.split('/').pop() || cloudKey
    const extension = path.extname(filename).toLowerCase().substring(1)
    const mimeType = getMimeTypeFromExtension(extension)

    const normalizedFilePath = `/api/files/serve/${encodeURIComponent(cloudKey)}?context=${context}`
    let workspaceIdFromKey: string | undefined

    if (context === 'execution') {
      workspaceIdFromKey = extractWorkspaceIdFromExecutionKey(cloudKey) || undefined
    } else if (context === 'workspace') {
      const segments = cloudKey.split('/')
      if (segments.length >= 2 && /^[a-f0-9-]{36}$/.test(segments[0])) {
        workspaceIdFromKey = segments[0]
      }
    }

    const viewerUrl = getViewerUrl(cloudKey, workspaceIdFromKey)

    // Store file in execution storage if executionContext is provided
    let userFile: UserFile | undefined

    if (executionContext) {
      signal?.throwIfAborted()
      // If file is already from execution context, create UserFile reference without re-uploading
      if (context === 'execution') {
        userFile = {
          id:
            sourceProvenance.source?.identity?.fileId ?? `file_${Date.now()}_${generateShortId(7)}`,
          name: filename,
          url: normalizedFilePath,
          size: fileBuffer.length,
          type: mimeType,
          key: cloudKey,
          context: 'execution',
        }
        logger.info(`Created UserFile reference for existing execution file: ${filename}`)
      } else {
        // Copy from workspace/other storage to execution storage
        try {
          userFile = await uploadExecutionFile(
            executionContext,
            fileBuffer,
            filename,
            mimeType,
            attributedUserId,
            sourceProvenance.copyProvenance
          )
          logger.info(`Copied file to execution storage: ${filename}`, { key: userFile.key })
        } catch (uploadError) {
          logger.warn(`Failed to copy file to execution storage:`, uploadError)
        }
      }
    }

    let parseResult: ParseResult
    if (extension === 'pdf') {
      parseResult = await handlePdfBuffer(
        fileBuffer,
        filename,
        fileType,
        normalizedFilePath,
        maxParsedOutputBytes,
        signal
      )
    } else if (extension === 'csv') {
      parseResult = await handleCsvBuffer(
        fileBuffer,
        filename,
        fileType,
        normalizedFilePath,
        maxParsedOutputBytes
      )
    } else if (isSupportedFileType(extension)) {
      parseResult = await handleGenericTextBuffer(
        fileBuffer,
        filename,
        extension,
        fileType,
        normalizedFilePath,
        maxParsedOutputBytes,
        signal
      )
    } else {
      parseResult = handleGenericBuffer(
        fileBuffer,
        filename,
        extension,
        fileType,
        maxParsedOutputBytes
      )
      parseResult.filePath = normalizedFilePath
    }

    if (originalFilename) {
      parseResult.originalName = originalFilename
    }

    parseResult.viewerUrl = viewerUrl

    // Attach userFile to the result
    if (userFile) {
      parseResult.userFile = userFile
    }
    if (parseResult.success && sourceProvenance.source) {
      parseResult.provenanceSource = sourceProvenance.source
    }
    if (parseResult.success) parseResult.storedSource = { context, key: cloudKey }

    signal?.throwIfAborted()

    return parseResult
  } catch (error) {
    signal?.throwIfAborted()
    logger.error(`Error handling cloud file ${filePath}:`, error)

    const errorMessage = (error as Error).message
    if (isPayloadSizeLimitError(error)) {
      logger.warn('Rejected oversized cloud file parse payload', {
        maxBytes: error.maxBytes,
        observedBytes: error.observedBytes,
        label: error.label,
        filePath,
      })
      return {
        success: false,
        error:
          error.label === 'parsed file output'
            ? getParsedOutputTooLargeMessage(error.maxBytes)
            : `File is too large to parse safely. Maximum supported download size is ${prettySize(
                error.maxBytes
              )}.`,
        filePath,
      }
    }

    if (errorMessage.includes('Access denied') || errorMessage.includes('Forbidden')) {
      throw new Error(`Error accessing file from cloud storage: ${errorMessage}`)
    }

    return {
      success: false,
      error: `Error accessing file from cloud storage: ${errorMessage}`,
      filePath,
    }
  }
}

/**
 * Handle local file
 */
async function handleLocalFile(
  filePath: string,
  fileType: string,
  attributedUserId: string,
  fileReadAccess: FileReadAccessContext,
  executionContext?: ExecutionContext,
  signal?: AbortSignal,
  maxDownloadBytes = MAX_DOWNLOAD_SIZE_BYTES,
  maxParsedOutputBytes?: number
): Promise<ParseResult> {
  try {
    signal?.throwIfAborted()
    const storageKey = isInternalFileUrl(filePath) ? extractStorageKey(filePath) : filePath
    const filename = storageKey.split('/').pop() || storageKey

    const context = inferContextFromKey(storageKey)
    try {
      await assertUserFileContentAccess({ key: storageKey, context }, fileReadAccess)
    } catch {
      logger.warn('Unauthorized local file parse attempt', { filename })
      return {
        success: false,
        error: 'File not found',
        filePath,
      }
    }

    const sourceProvenance = await resolveParserFileProvenance(
      { key: storageKey, context },
      fileReadAccess,
      attributedUserId
    )

    const fullPath = path.join(UPLOAD_DIR_SERVER, storageKey)

    logger.info('Processing local file:', fullPath)

    try {
      await fsPromises.access(fullPath)
    } catch {
      throw new Error(`File not found: ${filename}`)
    }

    const stats = await fsPromises.stat(fullPath)
    assertKnownSizeWithinLimit(stats.size, maxDownloadBytes, 'local file')

    const fileBuffer = await readNodeStreamToBufferWithLimit(createReadStream(fullPath), {
      maxBytes: maxDownloadBytes,
      label: 'local file',
      signal,
    })
    const extension = path.extname(filename).toLowerCase().substring(1)
    const result = await parseBuffer(fileBuffer, extension, { signal })
    if (result.metadata?.degraded === true) {
      return {
        success: false,
        error: degradedParseMessage(filename, result.metadata.warning),
        filePath,
      }
    }
    const content = assertParsedContentWithinLimit(result.content, maxParsedOutputBytes)
    signal?.throwIfAborted()
    const hash = createHash('md5').update(fileBuffer).digest('hex')

    const mimeType = fileType || getMimeTypeFromExtension(extension)

    // Store file in execution storage if executionContext is provided
    let userFile: UserFile | undefined
    if (executionContext) {
      signal?.throwIfAborted()
      try {
        userFile = await uploadExecutionFile(
          executionContext,
          fileBuffer,
          filename,
          mimeType,
          attributedUserId,
          sourceProvenance.copyProvenance
        )
        logger.info(`Stored local file in execution storage: ${filename}`, { key: userFile.key })
      } catch (uploadError) {
        logger.warn(`Failed to store local file in execution storage:`, uploadError)
      }
    }

    signal?.throwIfAborted()
    return {
      success: true,
      content,
      filePath,
      userFile,
      provenanceSource: sourceProvenance.source,
      storedSource: { context, key: storageKey },
      metadata: {
        fileType: mimeType,
        size: fileBuffer.length,
        hash,
        processingTime: 0,
      },
    }
  } catch (error) {
    signal?.throwIfAborted()
    logger.error(`Error handling local file ${filePath}:`, error)
    if (isPayloadSizeLimitError(error)) {
      logger.warn('Rejected oversized local file parse payload', {
        maxBytes: error.maxBytes,
        observedBytes: error.observedBytes,
        label: error.label,
        filePath,
      })
      return {
        success: false,
        error:
          error.label === 'parsed file output'
            ? getParsedOutputTooLargeMessage(error.maxBytes)
            : `File is too large to parse safely. Maximum supported local file size is ${prettySize(
                error.maxBytes
              )}.`,
        filePath,
      }
    }

    return {
      success: false,
      error: `Error processing local file: ${(error as Error).message}`,
      filePath,
    }
  }
}

/**
 * Handle a PDF buffer directly in memory
 */
async function handlePdfBuffer(
  fileBuffer: Buffer,
  filename: string,
  fileType?: string,
  originalPath?: string,
  maxParsedOutputBytes?: number,
  signal?: AbortSignal
): Promise<ParseResult> {
  try {
    signal?.throwIfAborted()
    logger.info(`Parsing PDF in memory: ${filename}`)

    const result = await parseBufferAsPdf(fileBuffer, signal)

    const content =
      result.content ||
      createPdfFallbackMessage(result.metadata?.pageCount || 0, fileBuffer.length, originalPath)
    const limitedContent = assertParsedContentWithinLimit(content, maxParsedOutputBytes)

    return {
      success: true,
      content: limitedContent,
      filePath: originalPath || filename,
      metadata: {
        fileType: fileType || 'application/pdf',
        size: fileBuffer.length,
        hash: createHash('md5').update(fileBuffer).digest('hex'),
        processingTime: 0,
      },
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) throw error

    logger.error('Failed to parse PDF in memory:', error)

    const content = createPdfFailureMessage(
      fileBuffer.length,
      originalPath || filename,
      (error as Error).message
    )

    return {
      success: true,
      content,
      filePath: originalPath || filename,
      metadata: {
        fileType: fileType || 'application/pdf',
        size: fileBuffer.length,
        hash: createHash('md5').update(fileBuffer).digest('hex'),
        processingTime: 0,
      },
    }
  }
}

/**
 * Handle a CSV buffer directly in memory
 */
async function handleCsvBuffer(
  fileBuffer: Buffer,
  filename: string,
  fileType?: string,
  originalPath?: string,
  maxParsedOutputBytes?: number
): Promise<ParseResult> {
  try {
    logger.info(`Parsing CSV in memory: ${filename}`)

    const { parseBuffer } = await import('@/lib/file-parsers')
    const result = await parseBuffer(fileBuffer, 'csv')

    return {
      success: true,
      content: assertParsedContentWithinLimit(result.content, maxParsedOutputBytes),
      filePath: originalPath || filename,
      metadata: {
        fileType: fileType || 'text/csv',
        size: fileBuffer.length,
        hash: createHash('md5').update(fileBuffer).digest('hex'),
        processingTime: 0,
      },
    }
  } catch (error) {
    if (isPayloadSizeLimitError(error)) throw error

    logger.error('Failed to parse CSV in memory:', error)
    return {
      success: false,
      error: `Failed to parse CSV: ${(error as Error).message}`,
      filePath: originalPath || filename,
      metadata: {
        fileType: 'text/csv',
        size: 0,
        hash: '',
        processingTime: 0,
      },
    }
  }
}

/**
 * Handle a generic text file buffer in memory
 */
async function handleGenericTextBuffer(
  fileBuffer: Buffer,
  filename: string,
  extension: string,
  fileType?: string,
  originalPath?: string,
  maxParsedOutputBytes?: number,
  signal?: AbortSignal
): Promise<ParseResult> {
  try {
    logger.info(`Parsing text file in memory: ${filename}`)

    try {
      const { parseBuffer, isSupportedFileType } = await import('@/lib/file-parsers')

      if (isSupportedFileType(extension)) {
        const result = await parseBuffer(fileBuffer, extension, { signal })
        if (result.metadata?.degraded === true) {
          return {
            success: false,
            error: degradedParseMessage(filename, result.metadata.warning),
            filePath: originalPath || filename,
          }
        }

        return {
          success: true,
          content: assertParsedContentWithinLimit(result.content, maxParsedOutputBytes),
          filePath: originalPath || filename,
          metadata: {
            fileType: fileType || getMimeTypeFromExtension(extension),
            size: fileBuffer.length,
            hash: createHash('md5').update(fileBuffer).digest('hex'),
            processingTime: 0,
          },
        }
      }
    } catch (parserError) {
      signal?.throwIfAborted()
      if (isPayloadSizeLimitError(parserError)) throw parserError
      if (isFileParserError(parserError) && parserError.code === 'complexity_limit') {
        throw parserError
      }

      logger.warn('Specialized parser failed, falling back to generic parsing:', parserError)
    }

    const content = fileBuffer.toString('utf-8')
    const limitedContent = assertParsedContentWithinLimit(content, maxParsedOutputBytes)

    return {
      success: true,
      content: limitedContent,
      filePath: originalPath || filename,
      metadata: {
        fileType: fileType || getMimeTypeFromExtension(extension),
        size: fileBuffer.length,
        hash: createHash('md5').update(fileBuffer).digest('hex'),
        processingTime: 0,
      },
    }
  } catch (error) {
    if (isPayloadSizeLimitError(error)) throw error

    logger.error('Failed to parse text file in memory:', error)
    return {
      success: false,
      error: `Failed to parse file: ${(error as Error).message}`,
      filePath: originalPath || filename,
      metadata: {
        fileType: 'text/plain',
        size: 0,
        hash: '',
        processingTime: 0,
      },
    }
  }
}

/**
 * Handle a generic binary buffer
 */
function handleGenericBuffer(
  fileBuffer: Buffer,
  filename: string,
  extension: string,
  fileType?: string,
  maxParsedOutputBytes?: number
): ParseResult {
  const normalizedExtension = extension.toLowerCase()
  const content =
    !BINARY_EXTENSIONS.has(normalizedExtension) && isLikelyTextBuffer(fileBuffer)
      ? assertParsedContentWithinLimit(fileBuffer.toString('utf-8'), maxParsedOutputBytes)
      : `[Binary ${normalizedExtension.toUpperCase()} file - ${fileBuffer.length} bytes]`

  return {
    success: true,
    content,
    filePath: filename,
    metadata: {
      fileType: fileType || getMimeTypeFromExtension(extension),
      size: fileBuffer.length,
      hash: createHash('md5').update(fileBuffer).digest('hex'),
      processingTime: 0,
    },
  }
}

/**
 * Parse a PDF buffer
 */
async function parseBufferAsPdf(buffer: Buffer, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted()
    const { PdfParser } = await import('@/lib/file-parsers/pdf-parser')
    const parser = new PdfParser()
    logger.info('Using main PDF parser for buffer')

    return await parser.parseBuffer(buffer, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(`PDF parsing failed: ${(error as Error).message}`)
  }
}

/**
 * Format bytes to human readable size
 */
/**
 * A parser that could not read the document but returned scraped bytes or a
 * placeholder sentence flags the result `degraded`; that must reach the model
 * as a failure, never as the file's content.
 */
function degradedParseMessage(filename: string, warning: string | undefined): string {
  return `Could not extract text from ${filename}${warning ? `: ${warning}` : ''}`
}

function prettySize(bytes: number): string {
  if (bytes === 0) return '0 Bytes'

  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))

  return `${Number.parseFloat((bytes / 1024 ** i).toFixed(2))} ${sizes[i]}`
}

/**
 * Create a formatted message for PDF content
 */
function createPdfFallbackMessage(pageCount: number, size: number, path?: string): string {
  const formattedPath = path || 'Unknown path'

  return `PDF document - ${pageCount} page(s), ${prettySize(size)}
Path: ${formattedPath}

This file appears to be a PDF document that could not be fully processed as text.
Please use a PDF viewer for best results.`
}

/**
 * Create error message for PDF parsing failure and make it more readable
 */
function createPdfFailureMessage(size: number, path: string, error: string): string {
  return `PDF document - Processing failed, ${prettySize(size)}
Path: ${path}
Error: ${error}

This file appears to be a PDF document that could not be processed.
Please use a PDF viewer for best results.`
}
