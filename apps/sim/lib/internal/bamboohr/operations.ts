import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { stripTrailingSlashes } from '@sim/utils/string'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type { BambooHRUploadEmployeeFileInput } from '@/lib/internal/bamboohr/schema'
import { processFilesToUserFiles } from '@/lib/uploads/utils/file'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import { docNotReadyResponse } from '@/lib/uploads/utils/servable-file-response'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import { bambooHRHeaders, bambooHRId, bambooHRUrl } from '@/tools/bamboohr/utils'

const logger = createLogger('BambooHROperations')

/** BambooHR refuses employee files of 20 MB or more. */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 - 1
const REQUEST_TIMEOUT_MS = 60_000

export interface BambooHROperationContext {
  userId: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
  requestId: string
  signal?: AbortSignal
}

function failure(error: string, status: number): Response {
  return Response.json({ success: false, error }, { status })
}

/** The new file's ID, the last path segment of the `Location` BambooHR returns. */
function bambooHRFileIdFromLocation(location: string | null): string | null {
  const id = location && stripTrailingSlashes(location.split('?')[0]).split('/').pop()
  return id && /^\d+$/.test(id) ? id : null
}

export async function executeBambooHRUploadEmployeeFile(
  input: BambooHRUploadEmployeeFileInput,
  context: BambooHROperationContext
): Promise<Response> {
  context.signal?.throwIfAborted()
  let url: string
  let category: string
  try {
    const employeeId = bambooHRId(input.employeeId, 'Employee ID')
    category = bambooHRId(input.fileCategoryId, 'File section ID')
    url = bambooHRUrl(input, `/api/v1/employees/${employeeId}/files`)
  } catch (error) {
    return failure(getErrorMessage(error, 'Invalid request'), 400)
  }

  if (typeof input.file === 'string') return failure('Invalid file input', 400)
  const userFile = processFilesToUserFiles([input.file], context.requestId, logger)[0]
  if (!userFile) return failure('Invalid file input', 400)
  const denied = await assertToolFileAccess(userFile.key, context, context.requestId, logger)
  if (denied) return denied

  let buffer: Buffer
  try {
    buffer = (
      await downloadServableFileFromStorage(userFile, context.requestId, logger, {
        reader: context.fileReader,
        maxBytes: MAX_UPLOAD_BYTES,
        signal: context.signal,
      })
    ).buffer
  } catch (error) {
    context.signal?.throwIfAborted()
    const notReady = docNotReadyResponse(error)
    if (notReady) return notReady
    if (isPayloadSizeLimitError(error)) return failure('BambooHR files must be under 20 MB', 413)
    return failure(getErrorMessage(error, 'Failed to read the file'), 500)
  }

  const form = new FormData()
  form.append('fileName', input.fileName?.trim() || userFile.name)
  form.append('category', category)
  form.append('share', input.share === true ? 'yes' : 'no')
  form.append('file', new Blob([new Uint8Array(buffer)]), userFile.name)

  const response = await outboundFetch(url, {
    method: 'POST',
    headers: bambooHRHeaders(input),
    body: form,
    redirect: 'error',
    signal: context.signal
      ? AbortSignal.any([context.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  await response.body?.cancel().catch(() => {})
  if (!response.ok) {
    const reason = response.headers.get('x-bamboohr-error-message')
    return failure(
      `BambooHR refused the upload (HTTP ${response.status})${reason ? `: ${reason.slice(0, 300)}` : ''}`,
      response.status
    )
  }
  return Response.json({
    success: true,
    output: { fileId: bambooHRFileIdFromLocation(response.headers.get('location')) },
  })
}
