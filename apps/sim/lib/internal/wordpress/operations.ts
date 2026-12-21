import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { WordPressOperationError } from '@/lib/internal/wordpress/errors'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import {
  getFileExtension,
  getMimeTypeFromExtension,
  processSingleFileToUserFile,
} from '@/lib/uploads/utils/file'
import type { RawFileInput } from '@/lib/uploads/utils/file-schemas'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { safeUrlPathSegment } from '@/tools/url-path'
import type { WordPressUploadMediaResponse } from '@/tools/wordpress/types'

const logger = createLogger('WordPressOperations')
const WORDPRESS_COM_API_BASE = 'https://public-api.wordpress.com/wp/v2/sites'
const MAX_WORDPRESS_RESPONSE_BYTES = 2 * 1024 * 1024

interface WordPressMediaPayload {
  id: number
  date: string
  slug: string
  type: string
  link: string
  title: { rendered: string }
  caption: { rendered: string }
  alt_text: string
  media_type: string
  mime_type: string
  source_url: string
  media_details?: { width?: number; height?: number; file?: string }
}

export interface WordPressOperationContext {
  userId: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

export interface WordPressUploadMediaInput {
  accessToken: string
  siteId: string
  file?: RawFileInput | null
  filename?: string | null
  title?: string | null
  caption?: string | null
  altText?: string | null
  description?: string | null
}

export async function uploadWordPressMedia(
  input: WordPressUploadMediaInput,
  context: WordPressOperationContext
): Promise<WordPressUploadMediaResponse> {
  context.signal?.throwIfAborted()
  if (!input.file) {
    throw new WordPressOperationError('No file provided. Please upload a file.', 400)
  }
  let siteSegment: string
  try {
    siteSegment = safeUrlPathSegment(input.siteId, 'siteId')
  } catch (error) {
    throw new WordPressOperationError(getErrorMessage(error, 'Invalid siteId'), 400)
  }
  let userFile
  try {
    userFile = processSingleFileToUserFile(input.file, context.requestId, logger)
  } catch (error) {
    throw new WordPressOperationError(getErrorMessage(error, 'Failed to process file'), 400)
  }
  const denied = await assertToolFileAccess(userFile.key, context, context.requestId, logger)
  if (denied) throw new WordPressOperationError('File not found', denied.status)
  context.signal?.throwIfAborted()

  let fileBuffer: Buffer
  let resolvedContentType: string
  try {
    const servable = await downloadServableFileFromStorage(userFile, context.requestId, logger, {
      reader: context.fileReader,
      maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
    })
    fileBuffer = servable.buffer
    resolvedContentType = servable.contentType
  } catch (error) {
    throw new WordPressOperationError(
      `Failed to download file: ${getErrorMessage(error, 'Unknown error')}`,
      500
    )
  }
  context.signal?.throwIfAborted()

  const filename = input.filename || userFile.name
  const mimeType =
    resolvedContentType || userFile.type || getMimeTypeFromExtension(getFileExtension(filename))
  const formData = new FormData()
  formData.append('file', new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), filename)
  if (input.title) formData.append('title', input.title)
  if (input.caption) formData.append('caption', input.caption)
  if (input.altText) formData.append('alt_text', input.altText)
  if (input.description) formData.append('description', input.description)

  const response = await outboundFetch(`${WORDPRESS_COM_API_BASE}/${siteSegment}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${input.accessToken}` },
    body: formData,
    signal: context.signal,
  })
  if (!response.ok) {
    const errorText = await readResponseTextWithLimit(response, {
      maxBytes: MAX_WORDPRESS_RESPONSE_BYTES,
      label: 'WordPress error response',
      signal: context.signal,
    })
    let message = `WordPress API error: ${response.statusText}`
    try {
      const parsed = JSON.parse(errorText) as { message?: string; error?: string }
      message = parsed.message || parsed.error || message
    } catch {}
    throw new WordPressOperationError(message, response.status)
  }
  const media = await readResponseJsonWithLimit<WordPressMediaPayload>(response, {
    maxBytes: MAX_WORDPRESS_RESPONSE_BYTES,
    label: 'WordPress upload response',
    signal: context.signal,
  })
  return { success: true, output: { media } }
}
