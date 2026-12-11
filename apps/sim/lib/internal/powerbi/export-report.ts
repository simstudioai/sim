import { createLogger } from '@sim/logger'
import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import {
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import {
  isPayloadSizeLimitError,
  readResponseJsonWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import {
  POWERBI_EXPORT_DEFAULT_TIMEOUT_SECONDS,
  type PowerBIExportReportInput,
} from '@/lib/internal/powerbi/schema'
import { createInternalToolFileResult } from '@/lib/internal/tool-operations/file-result'
import { getMimeTypeFromExtension } from '@/lib/uploads/utils/file'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import {
  powerBICollection,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIWorkspace,
} from '@/tools/powerbi/utils'

const logger = createLogger('PowerBIExportReport')

const MAX_POWERBI_JSON_BYTES = 1024 * 1024
const DEFAULT_POLL_INTERVAL_MS = 5_000
const MIN_POLL_INTERVAL_MS = 1_000

/** Microsoft's sample restarts an export that failed while the capacity was busy, up to three times. */
const MAX_EXPORT_ATTEMPTS = 3
const CAPACITY_LOOKUP_TIMEOUT_MS = 10_000

const CAPACITY_REQUIREMENT =
  'Export to file requires a workspace on Premium, Embedded, or Fabric capacity; shared (Pro) capacity is not supported, and Premium Per User supports only paginated reports, one export per five minutes.'

/** A Power BI rejection, carrying the HTTP status the operation returns. */
export class PowerBIExportError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'PowerBIExportError'
  }
}

interface PowerBIExportContext {
  requestId: string
  signal?: AbortSignal
}

interface PowerBIExportJob {
  id: string
  status: string | null
  percentComplete: number | null
  reportName: string | null
  resourceFileExtension: string | null
  expirationTime: string | null
}

function powerBIRequest(
  url: string,
  accessToken: string,
  init: { method?: string; body?: string; maxResponseBytes: number; signal?: AbortSignal }
): Promise<SecureFetchResponse> {
  init.signal?.throwIfAborted()
  return secureFetchWithValidation(
    url,
    {
      method: init.method ?? 'GET',
      headers: powerBIHeaders(accessToken),
      body: init.body,
      profile: 'configuredEndpoint',
      maxResponseBytes: init.maxResponseBytes,
      signal: init.signal,
    },
    'powerBIUrl'
  )
}

async function readJson(response: SecureFetchResponse, signal?: AbortSignal): Promise<unknown> {
  return readResponseJsonWithLimit<unknown>(response, {
    maxBytes: MAX_POWERBI_JSON_BYTES,
    label: 'Power BI response',
    signal,
  })
}

/** The provider's message from a Power BI error body, which nests it under `error`. */
async function readProviderError(response: SecureFetchResponse): Promise<string> {
  const text = await response.text().catch(() => '')
  try {
    const data: unknown = JSON.parse(text)
    if (isRecordLike(data) && isRecordLike(data.error)) {
      const message = toStringOrNull(data.error.message)
      const code = toStringOrNull(data.error.code)
      if (message && code) return `${code}: ${message}`
      const single = message ?? code
      if (single) return single
    }
  } catch {}
  const trimmed = text.trim().slice(0, 500)
  return trimmed || `HTTP ${response.status} ${response.statusText}`.trim()
}

function projectExportJob(value: unknown): PowerBIExportJob {
  if (!isRecordLike(value) || typeof value.id !== 'string' || !value.id) {
    throw new PowerBIExportError('Power BI returned an invalid export job', 502)
  }
  return {
    id: value.id,
    status: toStringOrNull(value.status),
    percentComplete: toNumberOrNull(value.percentComplete),
    reportName: toStringOrNull(value.reportName),
    resourceFileExtension: toStringOrNull(value.resourceFileExtension),
    expirationTime: toStringOrNull(value.expirationTime),
  }
}

function buildExportBody(input: PowerBIExportReportInput): Record<string, unknown> {
  const pages = input.pageNames ?? []
  const settings = {
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.includeHiddenPages === true ? { includeHiddenPages: true } : {}),
  }
  const configuration = {
    ...(pages.length > 0 ? { pages: pages.map((pageName) => ({ pageName })) } : {}),
    ...(input.reportLevelFilter
      ? { reportLevelFilters: [{ filter: input.reportLevelFilter }] }
      : {}),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
  }
  return {
    format: input.format,
    ...(Object.keys(configuration).length > 0 ? { powerBIReportConfiguration: configuration } : {}),
  }
}

/**
 * Power BI does not document a distinct error for a workspace without capacity, so a rejected
 * start reads the workspace and names the requirement when the workspace is on shared capacity.
 */
async function describeStartFailure(
  input: PowerBIExportReportInput,
  response: SecureFetchResponse,
  signal?: AbortSignal
): Promise<PowerBIExportError> {
  const providerMessage = await readProviderError(response)
  if ([401, 404, 429].includes(response.status)) {
    return new PowerBIExportError(providerMessage, response.status)
  }
  const lookupTimeout = AbortSignal.timeout(CAPACITY_LOOKUP_TIMEOUT_MS)
  const onDedicatedCapacity = await readWorkspaceCapacity(
    input,
    signal ? AbortSignal.any([signal, lookupTimeout]) : lookupTimeout
  )
  signal?.throwIfAborted()
  if (onDedicatedCapacity === false) {
    return new PowerBIExportError(
      `This workspace is not on Premium, Embedded, or Fabric capacity, so Power BI cannot export its reports (${providerMessage}). ${CAPACITY_REQUIREMENT}`,
      400
    )
  }
  return new PowerBIExportError(
    onDedicatedCapacity === null
      ? `Power BI rejected the export: ${providerMessage}. ${CAPACITY_REQUIREMENT}`
      : `Power BI rejected the export: ${providerMessage}`,
    response.status
  )
}

/** Whether the workspace is on dedicated capacity, or null when Power BI does not say. */
async function readWorkspaceCapacity(
  input: PowerBIExportReportInput,
  signal?: AbortSignal
): Promise<boolean | null> {
  try {
    const response = await powerBIRequest(
      powerBIUrl(['groups'], { $filter: `id eq '${input.groupId.replace(/'/g, "''")}'` }),
      input.accessToken,
      { maxResponseBytes: MAX_POWERBI_JSON_BYTES, signal }
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return null
    }
    const [workspace] = powerBICollection(await readJson(response, signal))
    return workspace === undefined ? null : projectPowerBIWorkspace(workspace).isOnDedicatedCapacity
  } catch (error) {
    logger.warn('Could not read workspace capacity after a failed export', { error })
    return null
  }
}

/** Honors the provider's full Retry-After; a delay past the deadline ends the wait instead. */
function pollDelayMs(response: SecureFetchResponse): number {
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'), Number.MAX_SAFE_INTEGER)
  return Math.max(MIN_POLL_INTERVAL_MS, retryAfter ?? DEFAULT_POLL_INTERVAL_MS)
}

function exportFileName(input: PowerBIExportReportInput, job: PowerBIExportJob): string {
  const extension = (job.resourceFileExtension ?? `.${input.format.toLowerCase()}`).replace(
    /^\.?/,
    '.'
  )
  const requested = input.fileName?.trim()
  if (requested) {
    return requested.toLowerCase().endsWith(extension.toLowerCase())
      ? requested
      : `${requested}${extension}`
  }
  const base = (job.reportName ?? 'report').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'report'
  return `${base}${extension}`
}

interface ExportProgress {
  phase: 'waiting' | 'downloading'
  job: PowerBIExportJob | null
  /** HTTP status of the latest status check that failed with a throttle or server error. */
  lastPollFailure: number | null
}

interface ExportJobUpdate {
  job: PowerBIExportJob
  delayMs: number
  /** Retry-After on the response, which on a Failed job means the capacity was busy. */
  retryAfterMs: number | null
}

function timeoutError(timeoutMs: number, progress: ExportProgress): PowerBIExportError {
  const seconds = timeoutMs / 1000
  if (progress.phase === 'downloading') {
    return new PowerBIExportError(
      `The export finished, but downloading the file did not complete within ${seconds} seconds. Raise the timeout.`,
      504
    )
  }
  const failedPolls = progress.lastPollFailure
    ? `; the latest status checks failed with HTTP ${progress.lastPollFailure}`
    : ''
  return new PowerBIExportError(
    `The export did not finish within ${seconds} seconds (last status ${progress.job?.status ?? 'unknown'}, ${progress.job?.percentComplete ?? 0}% complete${failedPolls}). Raise the timeout or export fewer pages.`,
    504
  )
}

function jobUpdate(job: PowerBIExportJob, response: SecureFetchResponse): ExportJobUpdate {
  return {
    job,
    delayMs: pollDelayMs(response),
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), Number.MAX_SAFE_INTEGER),
  }
}

/**
 * Exports a report with Power BI's asynchronous exportToFile API: start the job, poll its status
 * until it succeeds, fails, or the timeout passes, then download the file into execution files.
 * The timeout covers the whole operation, download included.
 *
 * @see https://learn.microsoft.com/en-us/rest/api/power-bi/reports/export-to-file-in-group
 * @see https://learn.microsoft.com/en-us/power-bi/developer/embedded/export-to
 */
export async function executePowerBIExportReport(
  input: PowerBIExportReportInput,
  context: PowerBIExportContext
) {
  const timeoutMs = (input.timeoutSeconds ?? POWERBI_EXPORT_DEFAULT_TIMEOUT_SECONDS) * 1000
  const deadline = Date.now() + timeoutMs
  const deadlineSignal = AbortSignal.timeout(timeoutMs)
  const waitSignal = context.signal
    ? AbortSignal.any([context.signal, deadlineSignal])
    : deadlineSignal
  const progress: ExportProgress = { phase: 'waiting', job: null, lastPollFailure: null }
  try {
    return await runExport(input, context, { deadline, timeoutMs, waitSignal, progress })
  } catch (error) {
    context.signal?.throwIfAborted()
    if (deadlineSignal.aborted && !(error instanceof PowerBIExportError)) {
      throw timeoutError(timeoutMs, progress)
    }
    throw error
  }
}

async function startExport(
  input: PowerBIExportReportInput,
  reportPath: string[],
  signals: { wait: AbortSignal; caller?: AbortSignal }
): Promise<ExportJobUpdate> {
  const response = await powerBIRequest(
    powerBIUrl([...reportPath, 'ExportTo']),
    input.accessToken,
    {
      method: 'POST',
      body: JSON.stringify(buildExportBody(input)),
      maxResponseBytes: MAX_POWERBI_JSON_BYTES,
      signal: signals.wait,
    }
  )
  if (!response.ok) throw await describeStartFailure(input, response, signals.caller)
  return jobUpdate(projectExportJob(await readJson(response, signals.wait)), response)
}

async function runExport(
  input: PowerBIExportReportInput,
  context: PowerBIExportContext,
  wait: { deadline: number; timeoutMs: number; waitSignal: AbortSignal; progress: ExportProgress }
) {
  const { deadline, timeoutMs, waitSignal, progress } = wait
  const reportPath = ['groups', input.groupId, 'reports', input.reportId]
  const signals = { wait: waitSignal, caller: context.signal }

  let update = await startExport(input, reportPath, signals)
  let attempt = 1
  progress.job = update.job

  while (update.job.status !== 'Succeeded') {
    if (update.job.status === 'Failed') {
      const retryAfterMs = update.retryAfterMs
      if (
        retryAfterMs === null ||
        attempt >= MAX_EXPORT_ATTEMPTS ||
        Date.now() + retryAfterMs >= deadline
      ) {
        throw new PowerBIExportError(
          retryAfterMs === null
            ? 'Power BI reported that the export failed'
            : `Power BI reported that the export failed because the capacity was busy (attempt ${attempt} of ${MAX_EXPORT_ATTEMPTS}). Try again later.`,
          502
        )
      }
      await interruptibleSleep(retryAfterMs, waitSignal)
      waitSignal.throwIfAborted()
      attempt += 1
      update = await startExport(input, reportPath, signals)
      progress.job = update.job
      continue
    }

    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) throw timeoutError(timeoutMs, progress)
    await interruptibleSleep(Math.min(update.delayMs, remainingMs), waitSignal)
    waitSignal.throwIfAborted()
    const statusResponse = await powerBIRequest(
      powerBIUrl([...reportPath, 'exports', update.job.id]),
      input.accessToken,
      { maxResponseBytes: MAX_POWERBI_JSON_BYTES, signal: waitSignal }
    )
    if (statusResponse.status === 429 || statusResponse.status >= 500) {
      // The job keeps running on Power BI's side, so a throttled or failed poll waits and polls again.
      await statusResponse.body?.cancel().catch(() => {})
      progress.lastPollFailure = statusResponse.status
      update = { ...update, delayMs: pollDelayMs(statusResponse) }
      continue
    }
    if (!statusResponse.ok) {
      throw new PowerBIExportError(
        `Could not read the export status: ${await readProviderError(statusResponse)}`,
        statusResponse.status
      )
    }
    progress.lastPollFailure = null
    update = jobUpdate(projectExportJob(await readJson(statusResponse, waitSignal)), statusResponse)
    progress.job = update.job
  }

  const job = update.job
  progress.phase = 'downloading'
  const fileResponse = await powerBIRequest(
    `${powerBIUrl([...reportPath, 'exports', job.id])}/file`,
    input.accessToken,
    { maxResponseBytes: MAX_FILE_SIZE, signal: waitSignal }
  )
  if (!fileResponse.ok) {
    throw new PowerBIExportError(
      `Could not download the exported file: ${await readProviderError(fileResponse)}`,
      fileResponse.status
    )
  }
  let buffer: Buffer
  try {
    buffer = await readResponseToBufferWithLimit(fileResponse, {
      maxBytes: MAX_FILE_SIZE,
      label: 'Power BI export',
      signal: waitSignal,
    })
  } catch (error) {
    if (!isPayloadSizeLimitError(error)) throw error
    throw new PowerBIExportError(
      `The exported file is larger than ${MAX_FILE_SIZE / (1024 * 1024)} MB, the largest file a workflow can store. Export fewer pages or apply a report filter.`,
      413
    )
  }

  const name = exportFileName(input, job)
  const mimeType = getMimeTypeFromExtension(name.slice(name.lastIndexOf('.') + 1))
  logger.info('Exported Power BI report', {
    requestId: context.requestId,
    reportId: input.reportId,
    format: input.format,
    size: buffer.length,
  })

  return createInternalToolFileResult({ buffer, name, mimeType }, (file) => ({
    success: true,
    output: {
      file,
      exportId: job.id,
      reportName: job.reportName,
      format: input.format,
    },
  }))
}
