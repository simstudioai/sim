import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import {
  MAX_JSON_API_RESPONSE_BYTES,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type { FoundryUploadInput } from '@/lib/internal/palantir-foundry/schema'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { docNotReadyResponse } from '@/lib/uploads/utils/servable-file-response'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { extractErrorMessage } from '@/tools/error-extractors'
import { FOUNDRY_ERROR_EXTRACTOR } from '@/tools/palantir_foundry/utils'

const logger = createLogger('PalantirFoundryOperations')
const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000

interface FoundryUploadContext {
  userId: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

function failure(error: string, status: number): Response {
  return Response.json({ success: false, output: {}, error }, { status })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Authorizes a stored file, then sends its bytes to Foundry as one raw upload. */
export async function uploadToFoundry(
  input: FoundryUploadInput,
  buildUrl: (storedName: string) => string,
  mapOutput: (row: Record<string, unknown>) => Record<string, unknown>,
  { userId, workspaceId, fileReader, requestId, signal }: FoundryUploadContext
): Promise<Response> {
  const userFile = processFilesToUserFiles([input.file], requestId, logger)[0]
  if (!userFile) return failure('Invalid file input', 400)
  const denied = await assertToolFileAccess(
    userFile.key,
    { userId, workspaceId },
    requestId,
    logger
  )
  signal?.throwIfAborted()
  if (denied) return denied

  let buffer: Buffer
  try {
    const stored = await downloadServableFileFromStorage(userFile, requestId, logger, {
      reader: fileReader,
      maxBytes: MAX_BUFFERED_TRANSFER_BYTES,
      signal,
    })
    buffer = stored.buffer
  } catch (error) {
    signal?.throwIfAborted()
    const notReady = docNotReadyResponse(error)
    if (notReady) return notReady
    return failure(
      getErrorMessage(error, 'Failed to read the file'),
      isPayloadSizeLimitError(error) ? 413 : 500
    )
  }

  const response = await secureFetchWithValidation(buildUrl(userFile.name), {
    profile: 'configuredEndpoint',
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/octet-stream',
    },
    body: buffer,
    timeout: UPLOAD_TIMEOUT_MS,
    maxRedirects: 0,
    maxResponseBytes: MAX_JSON_API_RESPONSE_BYTES,
    logUrlValidationDetails: false,
    signal,
  })
  const data = parseJson(await response.text())
  if (!response.ok) {
    return failure(
      extractErrorMessage(
        { status: response.status, statusText: response.statusText, data },
        FOUNDRY_ERROR_EXTRACTOR
      ),
      response.status
    )
  }
  return Response.json({ success: true, output: mapOutput(toRecord(data)) })
}
