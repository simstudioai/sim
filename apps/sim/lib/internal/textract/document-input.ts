import type { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { NextResponse } from 'next/server'
import type { EgressProfile } from '@/lib/core/security/egress/profiles'
import { validateS3BucketName } from '@/lib/core/security/input-validation'
import {
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import { TextractOperationError } from '@/lib/internal/textract/errors'
import {
  isModelSafeWorkspaceFileKey,
  MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import type { RawFileInput } from '@/lib/uploads/utils/file'
import {
  extractStorageKey,
  isInternalFileUrl,
  processSingleFileToUserFile,
} from '@/lib/uploads/utils/file'
import {
  downloadServableFileFromStorage,
  resolveInternalFileUrl,
} from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'

type TextractLogger = ReturnType<typeof createLogger>

/** Textract's synchronous operations accept at most 10 MB of document bytes. */
const TEXTRACT_SYNC_MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

function documentTooLargeError(): TextractOperationError {
  return new TextractOperationError(
    'Document exceeds the 10 MB limit for synchronous Textract processing. For a larger PDF or TIFF, upload it to S3 and use Multi-Page mode where the operation supports it.',
    413
  )
}

interface ResolvedDocument {
  bytes: Buffer
  contentType: string
  isPdf: boolean
}

export type ResolveDocumentResult =
  { ok: true; document: ResolvedDocument } | { ok: false; response: NextResponse }

/**
 * `profile` distinguishes the two kinds of URL that reach here: a document URL
 * the caller supplied, and a presigned URL Sim minted against its own configured
 * object storage — which on a self-hosted deployment legitimately points at a
 * private or loopback MinIO.
 */
async function fetchDocumentBytes(
  url: string,
  profile: EgressProfile,
  signal?: AbortSignal
): Promise<{ bytes: Buffer; contentType: string }> {
  signal?.throwIfAborted()
  const urlValidation = await validateUrlWithDNS(url, 'Document URL', profile)
  if (!urlValidation.isValid) {
    throw new TextractOperationError(urlValidation.error || 'Invalid document URL', 400)
  }

  try {
    const response = await secureFetchWithPinnedIP(url, urlValidation.resolvedIP, {
      profile,
      method: 'GET',
      signal,
      maxResponseBytes: TEXTRACT_SYNC_MAX_DOCUMENT_BYTES,
    })
    if (!response.ok) {
      await response.text().catch(() => {})
      throw new TextractOperationError(
        `Failed to fetch document: ${response.statusText}`,
        response.status
      )
    }

    const arrayBuffer = await response.arrayBuffer()
    const contentType = response.headers.get('content-type') || 'application/octet-stream'
    return { bytes: Buffer.from(arrayBuffer), contentType }
  } catch (error) {
    if (isPayloadSizeLimitError(error)) throw documentTooLargeError()
    throw error
  }
}

export async function resolveDocumentInput(
  input: { file?: RawFileInput; filePath?: string },
  userId: string,
  workspaceId: string | undefined,
  fileReader: FileReader,
  requestId: string,
  logger: TextractLogger,
  signal?: AbortSignal
): Promise<ResolveDocumentResult> {
  signal?.throwIfAborted()
  if (input.file) {
    let userFile: ReturnType<typeof processSingleFileToUserFile>
    try {
      userFile = processSingleFileToUserFile(input.file, requestId, logger)
    } catch (error) {
      return {
        ok: false,
        response: NextResponse.json(
          { success: false, error: getErrorMessage(error, 'Failed to process file') },
          { status: 400 }
        ),
      }
    }

    const denied = await assertToolFileAccess(
      userFile.key,
      { userId, workspaceId },
      requestId,
      logger
    )
    if (denied) return { ok: false, response: denied }
    if (!(await isModelSafeWorkspaceFileKey(userFile.key))) {
      return {
        ok: false,
        response: NextResponse.json(
          { success: false, error: MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE },
          { status: 400 }
        ),
      }
    }

    signal?.throwIfAborted()
    let downloaded: Awaited<ReturnType<typeof downloadServableFileFromStorage>>
    try {
      downloaded = await downloadServableFileFromStorage(userFile, requestId, logger, {
        reader: fileReader,
        maxBytes: TEXTRACT_SYNC_MAX_DOCUMENT_BYTES,
      })
    } catch (error) {
      if (isPayloadSizeLimitError(error)) throw documentTooLargeError()
      throw error
    }
    const { buffer, contentType } = downloaded
    const resolvedContentType = contentType || userFile.type || 'application/octet-stream'

    return {
      ok: true,
      document: {
        bytes: buffer,
        contentType: resolvedContentType,
        isPdf:
          resolvedContentType.includes('pdf') ||
          Boolean(userFile.name?.toLowerCase().endsWith('.pdf')),
      },
    }
  }

  if (input.filePath) {
    let fileUrl = input.filePath
    const isInternalFilePath = isInternalFileUrl(fileUrl)

    if (isInternalFilePath) {
      const resolution = await resolveInternalFileUrl(
        fileUrl,
        { userId, workspaceId },
        requestId,
        logger
      )
      if (resolution.error) {
        return {
          ok: false,
          response: NextResponse.json(
            { success: false, error: resolution.error.message },
            { status: resolution.error.status }
          ),
        }
      }
      fileUrl = resolution.fileUrl || fileUrl
      if (!(await isModelSafeWorkspaceFileKey(extractStorageKey(input.filePath)))) {
        return {
          ok: false,
          response: NextResponse.json(
            { success: false, error: MODEL_UNSAFE_WORKSPACE_FILE_ERROR_MESSAGE },
            { status: 400 }
          ),
        }
      }
    } else if (fileUrl.startsWith('/')) {
      logger.warn('Invalid internal path', { requestId, userId, path: fileUrl.substring(0, 50) })
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: 'Invalid file path. Only uploaded files are supported for internal paths.',
          },
          { status: 400 }
        ),
      }
    } else {
      const urlValidation = await validateUrlWithDNS(fileUrl, 'Document URL', 'contentFetch')
      if (!urlValidation.isValid) {
        logger.warn('SSRF attempt blocked', {
          requestId,
          userId,
          url: fileUrl.substring(0, 100),
          error: urlValidation.error,
        })
        return {
          ok: false,
          response: NextResponse.json(
            { success: false, error: urlValidation.error },
            { status: 400 }
          ),
        }
      }
    }

    const fetched = await fetchDocumentBytes(
      fileUrl,
      isInternalFilePath ? 'configuredEndpoint' : 'contentFetch',
      signal
    )
    return {
      ok: true,
      document: {
        bytes: fetched.bytes,
        contentType: fetched.contentType,
        isPdf: fetched.contentType.includes('pdf') || fileUrl.toLowerCase().endsWith('.pdf'),
      },
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { success: false, error: 'Document input is required' },
      { status: 400 }
    ),
  }
}

export function parseS3Uri(s3Uri: string): { bucket: string; key: string } {
  const match = s3Uri.match(/^s3:\/\/([^/]+)\/(.+)$/)
  if (!match) {
    throw new TextractOperationError(
      `Invalid S3 URI format: ${s3Uri}. Expected format: s3://bucket-name/path/to/object`,
      400
    )
  }

  const bucket = match[1]
  const key = match[2]
  const bucketValidation = validateS3BucketName(bucket, 'S3 bucket name')
  if (!bucketValidation.isValid) {
    throw new TextractOperationError(bucketValidation.error || 'Invalid S3 bucket name', 400)
  }
  if (key.includes('..') || key.startsWith('/')) {
    throw new TextractOperationError('S3 key contains invalid path traversal sequences', 400)
  }
  return { bucket, key }
}
