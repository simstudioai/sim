import type { Readable } from 'node:stream'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import * as XLSX from 'xlsx'
import { validateMicrosoftGraphId } from '@/lib/core/security/input-validation'
import {
  createPinnedConnectionPool,
  type PinnedConnectionPool,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  secureFetchWithValidation,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import {
  isPayloadSizeLimitError,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { OneDriveOperationError } from '@/lib/internal/onedrive/errors'
import type { OneDriveUploadInput } from '@/lib/internal/onedrive/schema'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { downloadFileStream, headObject } from '@/lib/uploads/core/storage-service'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import {
  getExtensionFromMimeType,
  processSingleFileToUserFile,
  resolveTrustedFileContext,
} from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import { servesStoredBytes } from '@/lib/workspace-files/stored-bytes'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { UserFile } from '@/executor/types'
import type {
  MicrosoftGraphDriveItem,
  MicrosoftGraphIdentitySet,
  OneDriveToolParams,
} from '@/tools/onedrive/types'
import { driveBaseUrl, driveItemDetails, normalizeExcelValues } from '@/tools/onedrive/utils'

const MAX_GRAPH_JSON_BYTES = 2 * 1024 * 1024
const MAX_SIMPLE_UPLOAD_BYTES = 250 * 1024 * 1024
/** 32 × 320 KiB: inside Graph's recommended 5-10 MiB fragment size. */
const UPLOAD_FRAGMENT_BYTES = 32 * 320 * 1024
const SESSION_CANCEL_TIMEOUT_MS = 10_000
const MAX_EXCEL_CELLS = 1_000_000
const EXCEL_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const logger = createLogger('OneDriveOperations')

interface GraphApiError {
  error?: { message?: string }
}

interface DriveItemMetadata {
  id?: string
  name?: string
  folder?: Record<string, unknown>
  file?: { mimeType?: string }
}

type OneDriveDownloadInput = Pick<OneDriveToolParams, 'accessToken' | 'fileName' | 'driveId'> & {
  fileId: string
}

export interface OneDriveOperationContext {
  requestId?: string
  signal?: AbortSignal
  userId?: string
}

interface OneDriveFileData extends Record<string, unknown> {
  id: string
  name: string
  size: number
  webUrl: string
  createdDateTime: string
  lastModifiedDateTime: string
  file?: { mimeType?: string }
  parentReference?: { id: string; path: string }
  '@microsoft.graph.downloadUrl'?: string
  folder?: MicrosoftGraphDriveItem['folder']
  description?: string
  eTag?: string
  createdBy?: MicrosoftGraphIdentitySet
  lastModifiedBy?: MicrosoftGraphIdentitySet
}

interface ExcelWriteResult {
  success: boolean
  updatedRange?: string
  updatedRows?: number
  updatedColumns?: number
  updatedCells?: number
  error?: string
  details?: string
}

function oneDriveFileData(value: unknown): OneDriveFileData {
  if (!isRecordLike(value)) throw new Error('Microsoft Graph returned invalid file metadata')
  return value as OneDriveFileData
}

function fileTooLargeError(observedBytes: number): OneDriveOperationError {
  const sizeMB = (observedBytes / (1024 * 1024)).toFixed(2)
  return new OneDriveOperationError(
    `File size (${sizeMB}MB) exceeds the 250MB limit for uploading this file to OneDrive in one request.`,
    400
  )
}

/** The drive base URL, with an invalid drive ID reported as a bad request. */
function oneDriveBaseUrl(driveId: string | null | undefined): string {
  try {
    return driveBaseUrl(driveId ?? undefined)
  } catch (error) {
    throw new OneDriveOperationError(getErrorMessage(error, 'Invalid driveId'), 400)
  }
}

async function readGraphJson(
  response: SecureFetchResponse,
  signal?: AbortSignal
): Promise<unknown> {
  return readResponseJsonWithLimit<unknown>(response, {
    maxBytes: MAX_GRAPH_JSON_BYTES,
    label: 'Microsoft Graph response',
    signal,
  })
}

async function graphRequest(
  url: string,
  init: Omit<Parameters<typeof secureFetchWithValidation>[1], 'profile'>,
  label: string,
  signal?: AbortSignal,
  profile: 'configuredEndpoint' | 'contentFetch' = 'configuredEndpoint'
): Promise<SecureFetchResponse> {
  signal?.throwIfAborted()
  return secureFetchWithValidation(
    url,
    { ...init, profile, maxResponseBytes: MAX_GRAPH_JSON_BYTES, signal },
    label
  )
}

function uploadedFileOutput(fileData: OneDriveFileData, mimeType: string) {
  return {
    id: fileData.id,
    name: fileData.name,
    mimeType: fileData.file?.mimeType || mimeType,
    webViewLink: fileData.webUrl,
    webContentLink: fileData['@microsoft.graph.downloadUrl'],
    size: fileData.size,
    createdTime: fileData.createdDateTime,
    modifiedTime: fileData.lastModifiedDateTime,
    parentReference: fileData.parentReference,
    ...driveItemDetails(fileData),
  }
}

function excelColumnName(index: number): string {
  let current = index
  let name = ''
  while (current > 0) {
    const remainder = (current - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    current = Math.floor((current - 1) / 26)
  }
  return name
}

function rectangularExcelValues(values: ReturnType<typeof normalizeExcelValues>): unknown[][] {
  if (!values?.length) return []
  let rows: unknown[][]
  if (Array.isArray(values[0])) {
    rows = values as unknown[][]
  } else {
    const worksheet = XLSX.utils.json_to_sheet(values)
    rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, defval: '' })
  }
  let columns = 0
  for (const row of rows) columns = Math.max(columns, row.length)
  if (rows.length * columns > MAX_EXCEL_CELLS) {
    throw new Error(`Excel values exceed the ${MAX_EXCEL_CELLS.toLocaleString()}-cell limit`)
  }
  return rows.map((row) =>
    row.length === columns
      ? row
      : [...row, ...Array.from({ length: columns - row.length }, () => '')]
  )
}

async function writeExcelValues(
  driveBase: string,
  fileId: string,
  accessToken: string,
  values: ReturnType<typeof normalizeExcelValues>,
  context: OneDriveOperationContext
): Promise<ExcelWriteResult | undefined> {
  if (!values?.length) return undefined
  const itemBase = `${driveBase}/items/${encodeURIComponent(fileId)}`
  let sessionId: string | undefined
  try {
    const sessionResponse = await graphRequest(
      `${itemBase}/workbook/createSession`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ persistChanges: true }),
      },
      'sessionUrl',
      context.signal
    )
    if (sessionResponse.ok) {
      const session = await readGraphJson(sessionResponse, context.signal)
      if (isRecordLike(session) && typeof session.id === 'string') sessionId = session.id
    } else {
      await sessionResponse.body?.cancel()
    }

    let sheetName = 'Sheet1'
    try {
      const listResponse = await graphRequest(
        `${itemBase}/workbook/worksheets?$select=name&$orderby=position&$top=1`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            ...(sessionId ? { 'workbook-session-id': sessionId } : {}),
          },
        },
        'listUrl',
        context.signal
      )
      if (listResponse.ok) {
        const listed = await readGraphJson(listResponse, context.signal)
        const first = isRecordLike(listed) && Array.isArray(listed.value) ? listed.value[0] : null
        if (isRecordLike(first) && typeof first.name === 'string' && first.name) {
          sheetName = first.name
        }
      } else {
        await readResponseTextWithLimit(listResponse, {
          maxBytes: MAX_GRAPH_JSON_BYTES,
          label: 'Microsoft Graph worksheet error',
          signal: context.signal,
        })
      }
    } catch (error) {
      context.signal?.throwIfAborted()
      logger.warn('Failed to list OneDrive workbook worksheets; using Sheet1', {
        error: getErrorMessage(error),
        requestId: context.requestId,
      })
    }

    const processedValues = rectangularExcelValues(values)
    const rowCount = processedValues.length
    const columnCount = processedValues[0]?.length || 0
    const range = `A1:${columnCount > 0 ? excelColumnName(columnCount) : 'A'}${rowCount || 1}`
    const rangeUrl = new URL(
      `${itemBase}/workbook/worksheets('${encodeURIComponent(sheetName)}')/range(address='${encodeURIComponent(range)}')`
    )
    const writeResponse = await graphRequest(
      rangeUrl.toString(),
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          ...(sessionId ? { 'workbook-session-id': sessionId } : {}),
        },
        body: JSON.stringify({ values: processedValues }),
      },
      'excelWriteUrl',
      context.signal
    )
    if (!writeResponse.ok) {
      const details = await readResponseTextWithLimit(writeResponse, {
        maxBytes: MAX_GRAPH_JSON_BYTES,
        label: 'Microsoft Graph Excel error',
        signal: context.signal,
      })
      return {
        success: false,
        error: `Excel write failed: ${writeResponse.statusText || 'unknown'}`,
        details,
      }
    }
    const written = await readGraphJson(writeResponse, context.signal)
    const data = toRecord(written)
    const returnedValues = Array.isArray(data.values) ? data.values : []
    const firstRow = Array.isArray(returnedValues[0]) ? returnedValues[0] : []
    return {
      success: true,
      updatedRange:
        typeof data.address === 'string'
          ? data.address
          : typeof data.addressLocal === 'string'
            ? data.addressLocal
            : undefined,
      updatedRows: returnedValues.length,
      updatedColumns: firstRow.length,
      updatedCells: returnedValues.length * firstRow.length,
    }
  } catch (error) {
    context.signal?.throwIfAborted()
    return { success: false, error: getErrorMessage(error, 'Unknown error during Excel write') }
  } finally {
    if (sessionId && !context.signal?.aborted) {
      try {
        const response = await graphRequest(
          `${itemBase}/workbook/closeSession`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'workbook-session-id': sessionId,
            },
          },
          'closeSessionUrl',
          context.signal
        )
        await response.body?.cancel()
      } catch (error) {
        context.signal?.throwIfAborted()
        logger.warn('Failed to close OneDrive workbook session', {
          error: getErrorMessage(error),
          requestId: context.requestId,
        })
      }
    }
  }
}

export async function uploadOneDriveFile(
  input: OneDriveUploadInput,
  context: OneDriveOperationContext
) {
  context.signal?.throwIfAborted()
  const excelValues = normalizeExcelValues(input.values)
  const isExcelCreation = input.mimeType === EXCEL_MIME_TYPE && !input.file
  const isStoredFileMode = Boolean(input.file || isExcelCreation)
  let fileBuffer: Buffer | string | undefined
  let largeFile: { userFile: UserFile; totalBytes: number } | undefined
  let mimeType: string
  let fileName = input.fileName

  if (!isStoredFileMode) {
    fileBuffer = input.content || ''
    mimeType = 'text/plain'
    if (!fileName.endsWith('.txt')) fileName = `${fileName.replace(/\.[^.]*$/, '')}.txt`
  } else if (isExcelCreation) {
    const workbook = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[]]), 'Sheet1')
    fileBuffer = Buffer.from(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }))
    mimeType = EXCEL_MIME_TYPE
  } else {
    if (!input.file) throw new OneDriveOperationError('No file provided', 400)
    if (!context.userId) throw new OneDriveOperationError('Authentication required', 401)
    const requestId = context.requestId || 'onedrive-operation'
    let userFile: UserFile
    try {
      userFile = processSingleFileToUserFile(input.file, requestId, logger)
    } catch (error) {
      throw new OneDriveOperationError(getErrorMessage(error, 'Failed to process file'), 400)
    }
    const denied = await assertToolFileAccess(userFile.key, context.userId, requestId, logger)
    context.signal?.throwIfAborted()
    if (denied) throw new OneDriveOperationError('File not found', denied.status)
    mimeType = userFile.type || 'application/octet-stream'
    // Sim pages and generated documents upload their rendered bytes, which only the buffered
    // servable download produces, so only files served byte-for-byte can stream, and only when
    // the stored object itself (not the caller's recorded size) is over the simple-upload limit.
    const storedBytes =
      userFile.size > MAX_SIMPLE_UPLOAD_BYTES && servesStoredBytes(userFile.type, userFile.name)
        ? await storedObjectSize(userFile, context.signal)
        : undefined
    if (storedBytes !== undefined && storedBytes > MAX_SIMPLE_UPLOAD_BYTES) {
      largeFile = { userFile, totalBytes: storedBytes }
    } else {
      try {
        // The stored size, once read, replaces a recorded size that overstated it, so the
        // download's own size check measures the real object.
        const sized = storedBytes === undefined ? userFile : { ...userFile, size: storedBytes }
        const downloaded = await downloadServableFileFromStorage(sized, requestId, logger, {
          maxBytes: MAX_SIMPLE_UPLOAD_BYTES,
          signal: context.signal,
        })
        fileBuffer = downloaded.buffer
        mimeType = downloaded.contentType || mimeType
      } catch (error) {
        context.signal?.throwIfAborted()
        if (isDocNotReadyError(error)) throw new OneDriveOperationError(docNotReadyMessage(), 409)
        if (isPayloadSizeLimitError(error)) {
          throw fileTooLargeError(error.observedBytes ?? userFile.size)
        }
        throw new OneDriveOperationError(
          `Failed to download file: ${getErrorMessage(error, 'Unknown error')}`,
          500
        )
      }
    }
  }

  if (fileBuffer !== undefined && Buffer.byteLength(fileBuffer) > MAX_SIMPLE_UPLOAD_BYTES) {
    throw fileTooLargeError(Buffer.byteLength(fileBuffer))
  }
  const hasExtension = fileName.includes('.') && fileName.lastIndexOf('.') > 0
  if (!hasExtension) {
    const extension = getExtensionFromMimeType(mimeType)
    if (extension) fileName = `${fileName}.${extension}`
  } else if (isExcelCreation && !fileName.endsWith('.xlsx')) {
    fileName = `${fileName.replace(/\.[^.]*$/, '')}.xlsx`
  }

  const folderId = input.folderId?.trim()
  if (isStoredFileMode && folderId) {
    const validation = validateMicrosoftGraphId(folderId, 'folderId')
    if (!validation.isValid) {
      throw new OneDriveOperationError(validation.error || 'Invalid folderId', 400)
    }
  }
  const driveBase = oneDriveBaseUrl(input.driveId)
  const parentPath = folderId
    ? `${driveBase}/items/${encodeURIComponent(folderId)}`
    : `${driveBase}/root`
  const itemPath = `${parentPath}:/${encodeURIComponent(fileName)}:`

  let fileData: OneDriveFileData
  if (largeFile) {
    fileData = await uploadInSession(
      largeFile.userFile,
      largeFile.totalBytes,
      itemPath,
      input,
      context
    )
  } else {
    let uploadUrl = `${itemPath}/content`
    if (input.conflictBehavior) {
      uploadUrl += `?@microsoft.graph.conflictBehavior=${input.conflictBehavior}`
    }
    const uploadResponse = await graphRequest(
      uploadUrl,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': mimeType },
        body: fileBuffer ?? '',
      },
      'uploadUrl',
      context.signal
    )
    if (!uploadResponse.ok) throw await uploadFailure(uploadResponse, context.signal)
    fileData = oneDriveFileData(await readGraphJson(uploadResponse, context.signal))
  }
  const excelWriteResult = isExcelCreation
    ? await writeExcelValues(driveBase, fileData.id, input.accessToken, excelValues, context)
    : undefined
  return {
    success: true as const,
    output: {
      file: uploadedFileOutput(fileData, mimeType),
      ...(excelWriteResult ? { excelWriteResult } : {}),
    },
  }
}

async function uploadFailure(
  response: SecureFetchResponse,
  signal?: AbortSignal
): Promise<OneDriveOperationError> {
  const details = await readResponseTextWithLimit(response, {
    maxBytes: MAX_GRAPH_JSON_BYTES,
    label: 'OneDrive upload error',
    signal,
  })
  const error = `OneDrive upload failed: ${response.statusText}`
  return new OneDriveOperationError(error, response.status, { success: false, error, details })
}

/**
 * Uploads a stored file through a Graph upload session, streaming it from storage one fragment
 * at a time so a multi-GB file is never held in memory.
 *
 * Graph requires each fragment except the last to be a multiple of 320 KiB, under 60 MiB, sent in
 * order, with the same total size in every `Content-Range`, and without an `Authorization` header
 * (the session URL is pre-authenticated). Simple upload replaces an existing file by default while
 * an upload session fails, so an unset conflict behavior is sent as `replace` to keep both paths
 * the same.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
 */
async function uploadInSession(
  userFile: UserFile,
  totalBytes: number,
  itemPath: string,
  input: OneDriveUploadInput,
  context: OneDriveOperationContext
): Promise<OneDriveFileData> {
  const sessionResponse = await graphRequest(
    `${itemPath}/createUploadSession`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        item: { '@microsoft.graph.conflictBehavior': input.conflictBehavior || 'replace' },
      }),
    },
    'createUploadSessionUrl',
    context.signal
  )
  if (!sessionResponse.ok) throw await uploadFailure(sessionResponse, context.signal)
  const session = toRecord(await readGraphJson(sessionResponse, context.signal))
  if (typeof session.uploadUrl !== 'string') {
    throw new OneDriveOperationError('Microsoft Graph returned no upload session URL', 502)
  }
  const uploadUrl = session.uploadUrl

  // One keep-alive connection for every fragment instead of a TLS handshake per 10 MiB.
  const connectionPool = createPinnedConnectionPool()
  try {
    const stream = await downloadFileStream({
      key: userFile.key,
      context: resolveTrustedFileContext(userFile.key, userFile.context),
    })
    try {
      const fragments = fragmentsOf(stream, UPLOAD_FRAGMENT_BYTES)
      let offset = 0
      for (let next = await fragments.next(); !next.done; next = await fragments.next()) {
        const fragment = next.value
        const end = offset + fragment.length - 1
        const isLast = end === totalBytes - 1
        // Graph commits the file on the fragment that reaches the declared total, so confirm the
        // stored object has nothing past it before sending that fragment.
        if (end >= totalBytes || (isLast && !(await fragments.next()).done)) {
          throw new OneDriveOperationError('Stored file is larger than its recorded size', 500)
        }
        const response = await uploadSessionRequest(
          uploadUrl,
          {
            method: 'PUT',
            headers: { 'Content-Range': `bytes ${offset}-${end}/${totalBytes}` },
            body: fragment,
            connectionPool,
          },
          context.signal
        )
        offset = end + 1
        if (!response.ok) throw await uploadFailure(response, context.signal)
        if (!isLast) {
          await response.body?.cancel()
          continue
        }
        if (response.status === 202) {
          await response.body?.cancel()
          throw new OneDriveOperationError('OneDrive did not finish the upload', 502)
        }
        return oneDriveFileData(await readGraphJson(response, context.signal))
      }
      throw new OneDriveOperationError('Stored file is smaller than its recorded size', 500)
    } finally {
      stream.destroy()
    }
  } catch (error) {
    await cancelUploadSession(uploadUrl, connectionPool, context)
    throw error
  } finally {
    connectionPool.destroy()
  }
}

/** Size of the stored object itself, which the upload session must declare exactly. */
async function storedObjectSize(userFile: UserFile, signal?: AbortSignal): Promise<number> {
  const stored = await headObject(
    userFile.key,
    resolveTrustedFileContext(userFile.key, userFile.context)
  )
  signal?.throwIfAborted()
  if (!stored) throw new OneDriveOperationError('File not found', 404)
  return stored.size
}

/**
 * A request to a session's upload URL. The URL comes out of a Graph response rather than from
 * configuration and is pre-authenticated, so it is judged as content and carries no token.
 */
function uploadSessionRequest(
  uploadUrl: string,
  init: Omit<Parameters<typeof secureFetchWithValidation>[1], 'profile'>,
  signal?: AbortSignal
): Promise<SecureFetchResponse> {
  return graphRequest(uploadUrl, init, 'uploadSessionUrl', signal, 'contentFetch')
}

/** Splits a byte stream into fragments of exactly `size` bytes, plus a shorter final one. */
async function* fragmentsOf(stream: Readable, size: number): AsyncGenerator<Buffer> {
  let fragment = Buffer.allocUnsafe(size)
  let filled = 0
  for await (const chunk of stream) {
    const data: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    let read = 0
    while (read < data.length) {
      const copied = data.copy(fragment, filled, read)
      filled += copied
      read += copied
      if (filled === size) {
        yield fragment
        fragment = Buffer.allocUnsafe(size)
        filled = 0
      }
    }
  }
  if (filled > 0) yield fragment.subarray(0, filled)
}

async function cancelUploadSession(
  uploadUrl: string,
  connectionPool: PinnedConnectionPool,
  context: OneDriveOperationContext
) {
  try {
    // Runs after a failure or a cancelled run, so it gets its own short deadline instead of the
    // run's signal; otherwise the session and its fragments linger until Graph expires them.
    const response = await uploadSessionRequest(
      uploadUrl,
      { method: 'DELETE', connectionPool },
      AbortSignal.timeout(SESSION_CANCEL_TIMEOUT_MS)
    )
    await response.body?.cancel()
  } catch (error) {
    logger.warn('Failed to cancel OneDrive upload session', {
      error: getErrorMessage(error),
      requestId: context.requestId,
    })
  }
}

async function fetchGraph(
  url: string,
  label: string,
  accessToken: string,
  maxResponseBytes: number,
  signal?: AbortSignal
) {
  const validation = await validateUrlWithDNS(url, label, 'contentFetch')
  signal?.throwIfAborted()
  if (!validation.isValid) {
    throw new OneDriveOperationError(validation.error || `Invalid ${label}`, 400)
  }
  return secureFetchWithPinnedIP(url, validation.resolvedIP, {
    profile: 'contentFetch',
    headers: { Authorization: `Bearer ${accessToken}` },
    maxResponseBytes,
    signal,
  })
}

async function graphError(response: SecureFetchResponse, fallback: string, signal?: AbortSignal) {
  const error: GraphApiError = await readResponseJsonWithLimit<GraphApiError>(response, {
    maxBytes: MAX_GRAPH_JSON_BYTES,
    label: 'OneDrive error response',
    signal,
  }).catch((): GraphApiError => ({}))
  return error.error?.message || fallback
}

export async function downloadOneDriveFile(
  input: OneDriveDownloadInput,
  context: OneDriveOperationContext
): Promise<InternalToolFileResult> {
  context.signal?.throwIfAborted()
  const itemUrl = `${oneDriveBaseUrl(input.driveId)}/items/${encodeURIComponent(input.fileId)}`
  const metadataResponse = await fetchGraph(
    itemUrl,
    'metadataUrl',
    input.accessToken,
    MAX_GRAPH_JSON_BYTES,
    context.signal
  )
  if (!metadataResponse.ok) {
    throw new OneDriveOperationError(
      await graphError(metadataResponse, 'Failed to get file metadata', context.signal),
      400
    )
  }
  const metadata = await readResponseJsonWithLimit<DriveItemMetadata>(metadataResponse, {
    maxBytes: MAX_GRAPH_JSON_BYTES,
    label: 'OneDrive metadata response',
    signal: context.signal,
  })
  if (metadata.folder && !metadata.file) {
    throw new OneDriveOperationError(
      `Cannot download folder "${metadata.name}". Please select a file instead.`,
      400
    )
  }

  const downloadResponse = await fetchGraph(
    `${itemUrl}/content`,
    'downloadUrl',
    input.accessToken,
    MAX_FILE_SIZE,
    context.signal
  )
  if (!downloadResponse.ok) {
    throw new OneDriveOperationError(
      await graphError(downloadResponse, 'Failed to download file', context.signal),
      400
    )
  }
  const buffer = await readResponseToBufferWithLimit(downloadResponse, {
    maxBytes: MAX_FILE_SIZE,
    label: 'OneDrive file download',
    signal: context.signal,
  })
  return createInternalToolFileResult(
    {
      buffer,
      name: input.fileName || metadata.name || 'download',
      mimeType: metadata.file?.mimeType || 'application/octet-stream',
    },
    (file) => ({ success: true, output: { file } })
  )
}

type OneDriveCopyInput = Pick<
  OneDriveToolParams,
  'accessToken' | 'driveId' | 'destinationDriveId' | 'destinationFileName'
> & { fileId: string; destinationFolderId: string }

/**
 * Starts an asynchronous driveItem copy. Graph says `parentReference` should carry both the
 * destination folder's `id` and its `driveId`, so when the caller names no drive the signed-in
 * user's drive ID is looked up first.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-copy
 */
export async function copyOneDriveItem(
  input: OneDriveCopyInput,
  context: OneDriveOperationContext
) {
  context.signal?.throwIfAborted()
  const sourceBase = oneDriveBaseUrl(input.driveId)
  let destinationDriveId = input.destinationDriveId?.trim() || input.driveId?.trim()
  if (!destinationDriveId) {
    const driveResponse = await graphRequest(
      `${sourceBase}?$select=id`,
      { method: 'GET', headers: { Authorization: `Bearer ${input.accessToken}` } },
      'driveUrl',
      context.signal
    )
    if (!driveResponse.ok) {
      throw new OneDriveOperationError(
        await graphError(driveResponse, 'Failed to read the OneDrive drive', context.signal),
        driveResponse.status
      )
    }
    const drive = toRecord(await readGraphJson(driveResponse, context.signal))
    if (typeof drive.id !== 'string' || !drive.id) {
      throw new OneDriveOperationError('Microsoft Graph returned no drive ID', 502)
    }
    destinationDriveId = drive.id
  }

  const response = await graphRequest(
    `${sourceBase}/items/${encodeURIComponent(input.fileId)}/copy`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${input.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parentReference: { driveId: destinationDriveId, id: input.destinationFolderId },
        ...(input.destinationFileName ? { name: input.destinationFileName } : {}),
      }),
    },
    'copyUrl',
    context.signal
  )
  if (response.status !== 202) {
    throw new OneDriveOperationError(
      await graphError(response, 'Failed to start OneDrive copy', context.signal),
      response.ok ? 502 : response.status
    )
  }
  await response.body?.cancel()
  const monitorUrl = response.headers.get('location') || undefined
  logger.info('OneDrive copy accepted for async processing', {
    fileId: input.fileId,
    requestId: context.requestId,
  })
  return {
    success: true as const,
    output: {
      sourceFileId: input.fileId,
      name: input.destinationFileName,
      monitorUrl,
    },
  }
}
