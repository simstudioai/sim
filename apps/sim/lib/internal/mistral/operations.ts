import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { ProviderCapacityDeferredError } from '@/lib/core/rate-limiter/provider-capacity-error'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { validateOpaqueModelInputProvenance } from '@/lib/execution/model-input-provenance'
import { decodeDataUriWithinLimit } from '@/lib/file-parsers/data-uri'
import { isFileParserError } from '@/lib/file-parsers/errors'
import { submitMistralOcr } from '@/lib/internal/mistral/client'
import { MistralOperationError } from '@/lib/internal/mistral/errors'
import { extractOcrImageFiles } from '@/lib/internal/mistral/images'
import type { MistralParseInput } from '@/lib/internal/mistral/input'
import { countMistralPdfPages } from '@/lib/internal/mistral/page-count'
import {
  createInternalToolFilesResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { MISTRAL_OCR_REQUEST_POLICY } from '@/lib/knowledge/documents/ocr-request-policy'
import {
  isModelSafeWorkspaceFileKey,
  MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import {
  extractStorageKey,
  isInternalFileUrl,
  processSingleFileToUserFile,
} from '@/lib/uploads/utils/file'
import {
  downloadFileFromUrl,
  downloadServableFileFromStorage,
  resolveInternalFileUrl,
  type ServableFile,
} from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { MAX_OCR_EXTRACTED_IMAGES } from '@/tools/mistral/types'

const logger = createLogger('MistralOperations')
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif'] as const

interface PreparedDocument {
  document: Record<string, string>
  expectedPages?: number
}

export interface MistralOperationContext {
  /** Absolute ingestion deadline shared by admission, retries, and transport. */
  deadlineAt?: number
  /** Exact page count already measured by the trusted knowledge PDF splitter. */
  expectedPages?: number
  headers: Headers
  /** Whether the key is the customer's own, as resolved by trusted ingestion code. */
  isBYOK?: boolean
  maxResponseBytes?: number
  requestId: string
  signal?: AbortSignal
  trustedCaller?: 'knowledge-ingestion'
  userId?: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
}

function fileSizeError(): MistralOperationError {
  return new MistralOperationError(413, {
    success: false,
    error: `File exceeds Mistral OCR's ${MISTRAL_OCR_REQUEST_POLICY.maxBytes.toLocaleString()}-byte request limit`,
  })
}

function inferMimeType(type: string | undefined, name: string | undefined): string {
  if (type && type !== 'application/octet-stream') return type
  const filename = name?.toLowerCase() ?? ''
  if (filename.endsWith('.png')) return 'image/png'
  if (filename.endsWith('.jpg') || filename.endsWith('.jpeg')) return 'image/jpeg'
  if (filename.endsWith('.gif')) return 'image/gif'
  if (filename.endsWith('.webp')) return 'image/webp'
  return 'application/pdf'
}

async function buildInlineDocument(
  file: Exclude<MistralParseInput['file'], string | undefined>,
  context: MistralOperationContext,
  measurePages: boolean
): Promise<PreparedDocument> {
  if (!context.userId && context.trustedCaller !== 'knowledge-ingestion') {
    throw new MistralOperationError(401, { success: false, error: 'Unauthorized' })
  }
  let userFile
  try {
    userFile = processSingleFileToUserFile(file, context.requestId, logger)
  } catch (error) {
    throw new MistralOperationError(400, {
      success: false,
      error: getErrorMessage(error, 'Failed to process file'),
    })
  }

  let mimeType = inferMimeType(userFile.type, userFile.name)
  let base64 = userFile.base64
  let sourceBuffer: Buffer | undefined
  if (!base64) {
    const denied = await assertToolFileAccess(
      userFile.key,
      { userId: context.userId ?? '', workspaceId: context.workspaceId },
      context.requestId,
      logger
    )
    context.signal?.throwIfAborted()
    if (denied) {
      throw new MistralOperationError(404, { success: false, error: 'File not found' })
    }
    if (!(await isModelSafeWorkspaceFileKey(userFile.key))) {
      throw new MistralOperationError(400, {
        success: false,
        error: MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE,
      })
    }
    context.signal?.throwIfAborted()
    let servableFile: ServableFile
    try {
      servableFile = await downloadServableFileFromStorage(userFile, context.requestId, logger, {
        reader: context.fileReader,
        maxBytes: MISTRAL_OCR_REQUEST_POLICY.maxBytes,
        signal: context.signal,
      })
    } catch (error) {
      if (isPayloadSizeLimitError(error)) throw fileSizeError()
      throw error
    }
    context.signal?.throwIfAborted()
    base64 = servableFile.buffer.toString('base64')
    sourceBuffer = servableFile.buffer
    if (servableFile.contentType && servableFile.contentType !== 'application/octet-stream') {
      mimeType = servableFile.contentType
    }
  }

  let inlineBytes: number
  try {
    if (base64.startsWith('data:')) {
      sourceBuffer = decodeDataUriWithinLimit(base64, MISTRAL_OCR_REQUEST_POLICY.maxBytes).buffer
      inlineBytes = sourceBuffer.length
    } else {
      inlineBytes = Buffer.byteLength(base64, 'base64')
    }
  } catch (error) {
    if (isFileParserError(error) && error.code === 'complexity_limit') throw fileSizeError()
    throw new MistralOperationError(400, {
      success: false,
      error: getErrorMessage(error, 'Invalid inline file data'),
    })
  }
  if (inlineBytes > MISTRAL_OCR_REQUEST_POLICY.maxBytes) throw fileSizeError()

  const payload = base64.startsWith('data:') ? base64 : `data:${mimeType};base64,${base64}`
  if (mimeType.startsWith('image/')) {
    return { document: { type: 'image_url', image_url: payload } }
  }
  const expectedPages = measurePages
    ? await countMistralPdfPages(sourceBuffer ?? Buffer.from(base64, 'base64'), context.signal)
    : undefined
  return { document: { type: 'document_url', document_url: payload }, expectedPages }
}

async function buildUrlDocument(
  filePath: string,
  context: MistralOperationContext,
  measurePages: boolean
): Promise<PreparedDocument> {
  let fileUrl = filePath
  if (isInternalFileUrl(filePath)) {
    if (!context.userId) {
      throw new MistralOperationError(401, { success: false, error: 'Unauthorized' })
    }
    const resolution = await resolveInternalFileUrl(
      filePath,
      { userId: context.userId ?? '', workspaceId: context.workspaceId },
      context.requestId,
      logger
    )
    context.signal?.throwIfAborted()
    if (resolution.error) {
      throw new MistralOperationError(resolution.error.status, {
        success: false,
        error: resolution.error.message,
      })
    }
    fileUrl = resolution.fileUrl || fileUrl
    if (!(await isModelSafeWorkspaceFileKey(extractStorageKey(filePath)))) {
      throw new MistralOperationError(400, {
        success: false,
        error: MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE,
      })
    }
  } else if (filePath.startsWith('/')) {
    throw new MistralOperationError(400, {
      success: false,
      error: 'Invalid file path. Only uploaded files are supported for internal paths.',
    })
  } else {
    const { validateUrlWithDNS } = await import('@/lib/core/security/input-validation.server')
    const validation = await validateUrlWithDNS(fileUrl, 'filePath', 'contentFetch')
    context.signal?.throwIfAborted()
    if (!validation.isValid) {
      throw new MistralOperationError(400, { success: false, error: validation.error })
    }
  }

  const pathname = new URL(fileUrl).pathname.toLowerCase()
  if (IMAGE_EXTENSIONS.some((extension) => pathname.endsWith(extension))) {
    return { document: { type: 'image_url', image_url: fileUrl } }
  }
  if (measurePages) {
    let buffer: Buffer
    try {
      buffer = await downloadFileFromUrl(fileUrl, {
        maxBytes: MISTRAL_OCR_REQUEST_POLICY.maxBytes,
        signal: context.signal,
        timeoutMs: Math.max(1, context.deadlineAt! - Date.now()),
        userId: context.userId,
      })
    } catch (error) {
      if (isPayloadSizeLimitError(error)) throw fileSizeError()
      throw error
    }
    context.signal?.throwIfAborted()
    const expectedPages = await countMistralPdfPages(buffer, context.signal)
    if (expectedPages !== undefined || buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      return {
        document: {
          type: 'document_url',
          document_url: `data:application/pdf;base64,${buffer.toString('base64')}`,
        },
        expectedPages,
      }
    }
  }
  return { document: { type: 'document_url', document_url: fileUrl } }
}

export async function executeMistralParse(
  input: MistralParseInput,
  context: MistralOperationContext
): Promise<{ success: true; output: unknown }> {
  context.signal?.throwIfAborted()
  const deadlineAt = context.deadlineAt ?? Date.now() + 120_000
  const controller = new AbortController()
  const signal = context.signal
    ? AbortSignal.any([context.signal, controller.signal])
    : controller.signal
  const timeoutError = new ProviderCapacityDeferredError('provider_timeout', {
    providerId: 'mistral',
    retryAfterMs: 60_000,
  })
  if (Date.now() >= deadlineAt) throw timeoutError
  const timeout = setTimeout(() => controller.abort(timeoutError), deadlineAt - Date.now())
  let removeAbortListener = () => {}
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    removeAbortListener = () => signal.removeEventListener('abort', onAbort)
  })
  try {
    return await Promise.race([
      executeMistralParseWithinDeadline(input, { ...context, deadlineAt, signal }),
      aborted,
    ])
  } finally {
    clearTimeout(timeout)
    removeAbortListener()
  }
}

/**
 * The workflow tool's parse. Only `mistral_parser_v3` extracts images, and it
 * returns them as stored files rather than base64 in the output; older tool
 * versions declare no image output, so they never ask Mistral for images.
 */
export async function executeMistralToolParse(
  toolId: string,
  input: MistralParseInput,
  context: MistralOperationContext
): Promise<{ success: true; output: unknown } | InternalToolFileResult> {
  if (toolId !== 'mistral_parser_v3' || !input.includeImageBase64) {
    return executeMistralParse({ ...input, includeImageBase64: undefined }, context)
  }
  const result = await executeMistralParse(
    {
      ...input,
      imageLimit: Math.min(input.imageLimit || MAX_OCR_EXTRACTED_IMAGES, MAX_OCR_EXTRACTED_IMAGES),
    },
    context
  )
  const { output, files } = extractOcrImageFiles(result.output)
  return createInternalToolFilesResult(files, (images) => ({
    success: true,
    output: { ...output, images },
  }))
}

async function executeMistralParseWithinDeadline(
  input: MistralParseInput,
  context: MistralOperationContext
): Promise<{ success: true; output: unknown }> {
  context.signal?.throwIfAborted()
  if (!context.userId && context.trustedCaller !== 'knowledge-ingestion') {
    throw new MistralOperationError(401, { success: false, error: 'Unauthorized' })
  }
  const provenance = validateOpaqueModelInputProvenance({
    headers: context.headers,
    payload: input,
    isInternalRequest: true,
  })
  if (!provenance.success) {
    throw new MistralOperationError(provenance.status, {
      success: false,
      error: provenance.error,
    })
  }

  const fileData = input.file || input.fileData
  const filePath = typeof fileData === 'string' ? fileData : input.filePath
  if (!fileData && (!filePath || filePath.trim() === '')) {
    throw new MistralOperationError(400, { success: false, error: 'File input is required' })
  }

  const body: Record<string, unknown> = { model: 'mistral-ocr-latest' }
  const trustedPages =
    context.trustedCaller === 'knowledge-ingestion' ? context.expectedPages : undefined
  const measurePages = trustedPages === undefined && !input.pages?.length
  let prepared: PreparedDocument | undefined
  if (fileData && typeof fileData === 'object') {
    prepared = await buildInlineDocument(fileData, context, measurePages)
  } else if (filePath) {
    prepared = await buildUrlDocument(filePath, context, measurePages)
  }
  body.document = prepared?.document
  context.signal?.throwIfAborted()
  if (input.pages) body.pages = input.pages
  if (input.includeImageBase64 !== undefined) {
    body.include_image_base64 = input.includeImageBase64
  }
  if (input.imageLimit) body.image_limit = input.imageLimit
  if (input.imageMinSize) body.image_min_size = input.imageMinSize
  if (input.tableFormat) body.table_format = input.tableFormat

  const output = await submitMistralOcr(
    input.apiKey,
    body,
    context.signal,
    context.maxResponseBytes,
    context.deadlineAt,
    {
      expectedPages: trustedPages ?? prepared?.expectedPages,
      maxAdmissionWaitMs: context.trustedCaller === 'knowledge-ingestion' ? 5000 : undefined,
      isBYOK: context.isBYOK,
    }
  )
  context.signal?.throwIfAborted()
  return { success: true, output }
}
