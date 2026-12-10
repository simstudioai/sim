import { createLogger } from '@sim/logger'
import { interruptibleSleep } from '@sim/utils/helpers'
import { getExecutionDeadlineAt } from '@/lib/core/execution-limits'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { secureFetchWithValidation } from '@/lib/core/security/input-validation.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  isPayloadSizeLimitError,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { AutodeskFormaOperationError } from '@/lib/internal/autodesk-forma/errors'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { autodeskHeaders, formatAutodeskError } from '@/tools/autodesk/shared'
import {
  type FormaSheetExportStatus,
  formaPathId,
  formaProjectUrl,
  mapSheetExport,
} from '@/tools/autodesk_forma/utils'

const logger = createLogger('AutodeskFormaOperations')

const SHEETS_API = '/construction/sheets/v1'
const MAX_JSON_RESPONSE_BYTES = 1024 * 1024
/** Upper bound on waiting for one export, whatever the execution timeout allows. */
const MAX_EXPORT_WAIT_MS = 15 * 60 * 1000
/** Time kept back from the execution deadline for downloading and storing the PDF. */
const DOWNLOAD_RESERVE_MS = 60 * 1000
const INITIAL_POLL_DELAY_MS = 2_000
const MAX_POLL_DELAY_MS = 10_000

interface AutodeskFormaExportSheetsInput {
  accessToken: string
  projectId: string
  userId?: string
  body: Record<string, unknown>
  outputFileName?: string
  waitForCompletion: boolean
}

interface AutodeskFormaOperationContext {
  requestId: string
  signal?: AbortSignal
}

type ExportOutput = FormaSheetExportStatus & { file?: unknown }

function sheetsRequestHeaders(input: AutodeskFormaExportSheetsInput, contentType?: string) {
  return autodeskHeaders({
    accessToken: input.accessToken,
    regionHeader: false,
    contentType,
    userId: input.userId,
  })
}

/** Throws the APS error message (secrets removed) for a non-2xx Sheets API response. */
async function throwForStatus(response: Response, signal?: AbortSignal): Promise<never> {
  const text = await readResponseTextWithLimit(response, {
    maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
    label: 'Autodesk error response',
    signal,
  }).catch(() => '')
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {}
  throw new AutodeskFormaOperationError(
    formatAutodeskError(response.status, body),
    response.status >= 400 && response.status < 600 ? response.status : 502
  )
}

async function sheetsJson(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
  const response = await outboundFetch(url, { ...init, signal, redirect: 'error' })
  if (!response.ok) return throwForStatus(response, signal)
  return readResponseJsonWithLimit(response, {
    maxBytes: MAX_JSON_RESPONSE_BYTES,
    label: 'Autodesk Sheets response',
    signal,
  })
}

/** The latest time to stop polling: the wait cap, or the execution deadline less the download reserve. */
function pollDeadline(signal?: AbortSignal): number {
  const cap = Date.now() + MAX_EXPORT_WAIT_MS
  const executionDeadline = getExecutionDeadlineAt(signal)?.getTime()
  return executionDeadline === undefined
    ? cap
    : Math.min(cap, executionDeadline - DOWNLOAD_RESERVE_MS)
}

function exportFileName(input: AutodeskFormaExportSheetsInput, exportId: string): string {
  const base = (input.outputFileName ?? '').trim().replace(/\.pdf$/i, '')
  const printable = Array.from(base)
    .filter((char) => char.charCodeAt(0) >= 32)
    .join('')
  const safe = printable.replace(/[\\/:*?"<>|]/g, '_').slice(0, 255)
  return `${safe || `sheets-export-${exportId}`}.pdf`
}

async function downloadExport(
  signedUrl: string,
  context: AutodeskFormaOperationContext
): Promise<{ buffer: Buffer; mimeType: string }> {
  if (!signedUrl.startsWith('https://')) {
    throw new AutodeskFormaOperationError('Autodesk returned a download URL that is not HTTPS', 502)
  }
  try {
    const response = await secureFetchWithValidation(
      signedUrl,
      {
        profile: 'contentFetch',
        method: 'GET',
        maxResponseBytes: MAX_BUFFERED_TRANSFER_BYTES,
        signal: context.signal,
      },
      'signedUrl'
    )
    if (!response.ok) {
      throw new AutodeskFormaOperationError(
        `Downloading the exported PDF failed with HTTP ${response.status}`,
        502
      )
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > MAX_BUFFERED_TRANSFER_BYTES) {
      throw new AutodeskFormaOperationError(
        `The exported PDF exceeds the ${MAX_BUFFERED_TRANSFER_BYTES}-byte file limit`,
        413
      )
    }
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim()
    return {
      buffer,
      mimeType:
        contentType && contentType !== 'application/octet-stream' ? contentType : 'application/pdf',
    }
  } catch (error) {
    context.signal?.throwIfAborted()
    if (error instanceof AutodeskFormaOperationError) throw error
    if (isPayloadSizeLimitError(error)) {
      throw new AutodeskFormaOperationError(
        `The exported PDF exceeds the ${MAX_BUFFERED_TRANSFER_BYTES}-byte file limit`,
        413
      )
    }
    throw error
  }
}

/**
 * Starts a Sheets PDF export. When asked to wait, polls the job until it succeeds, fails, or runs
 * out of time, then downloads the PDF from its signed URL into a Sim file. A job still running at
 * the deadline is returned as `processing` with its ID, so the caller can check on it later.
 *
 * @see https://aps.autodesk.com/en/docs/acc/v1/reference/http/sheets-exports-POST/
 * @see https://aps.autodesk.com/en/docs/acc/v1/reference/http/sheets-exports-exportId-GET/
 */
export async function exportSheets(
  input: AutodeskFormaExportSheetsInput,
  context: AutodeskFormaOperationContext
): Promise<{ success: true; output: ExportOutput } | InternalToolFileResult> {
  context.signal?.throwIfAborted()
  const started = mapSheetExport(
    await sheetsJson(
      formaProjectUrl(SHEETS_API, input.projectId, '/exports'),
      {
        method: 'POST',
        headers: sheetsRequestHeaders(input, 'application/json'),
        body: JSON.stringify(input.body),
      },
      context.signal
    )
  )
  if (!started.exportId) {
    throw new AutodeskFormaOperationError('Autodesk did not return an export ID', 502)
  }
  if (!input.waitForCompletion) return { success: true, output: started }

  const exportId = started.exportId
  const statusUrl = formaProjectUrl(
    SHEETS_API,
    input.projectId,
    `/exports/${formaPathId(exportId, 'Export ID')}`
  )
  const deadline = pollDeadline(context.signal)
  let current = started
  let delay = INITIAL_POLL_DELAY_MS
  while (current.status !== 'successful' && current.status !== 'failed') {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      logger.info('Sheet export still processing at the wait deadline', {
        requestId: context.requestId,
        exportId,
      })
      return { success: true, output: { ...current, exportId } }
    }
    await interruptibleSleep(Math.min(delay, remaining), context.signal)
    context.signal?.throwIfAborted()
    delay = Math.min(delay * 2, MAX_POLL_DELAY_MS)
    current = mapSheetExport(
      await sheetsJson(
        statusUrl,
        { method: 'GET', headers: sheetsRequestHeaders(input) },
        context.signal
      )
    )
  }

  if (current.status === 'failed') {
    const detail = current.exportError?.detail ?? current.exportError?.title
    throw new AutodeskFormaOperationError(
      `Sheet export ${exportId} failed${typeof detail === 'string' && detail ? `: ${detail}` : ''}`,
      502
    )
  }
  if (!current.signedUrl) {
    throw new AutodeskFormaOperationError(
      'The export succeeded but Autodesk returned no download URL; only the user who started an export can download it',
      502
    )
  }

  const { buffer, mimeType } = await downloadExport(current.signedUrl, context)
  const output: ExportOutput = { ...current, exportId }
  return createInternalToolFileResult(
    { buffer, mimeType, name: exportFileName(input, exportId) },
    (file) => ({ success: true, output: { ...output, file } })
  )
}
