import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import JSZip from 'jszip'
import { normalizeStringArray } from '@/lib/core/utils/arrays'
import {
  isPayloadSizeLimitError,
  readNodeStreamToBufferWithLimit,
  readResponseToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { declaredUncompressedSize } from '@/lib/file-parsers/office-text'
import { readZipCentralDirectoryStats } from '@/lib/file-parsers/zip-guard'
import {
  type QualysCredential,
  type QualysRequest,
  readQualysJson,
  sendQualysRequest,
} from '@/lib/internal/qualys/client'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { jobResultStatusLabel, QUALYS_PATCH_FAILURE_REASONS } from '@/lib/internal/qualys/reference'
import { bool, idTexts, num, pathId, records, text } from '@/lib/internal/qualys/values'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'

/** Largest report Sim downloads, compressed or not. */
const MAX_REPORT_BYTES = 50 * 1024 * 1024
/** A report archive holds one CSV; more entries than this is not a Qualys report. */
const MAX_REPORT_ARCHIVE_ENTRIES = 16

const gunzipAsync = promisify(gunzip)

type QualysPmPlatform = 'Windows' | 'Linux'

function pmRequest(
  method: 'GET' | 'POST',
  path: string,
  extra: Pick<QualysRequest, 'query' | 'json'> = {}
): QualysRequest {
  return { service: 'pm', method, path, accept: 'application/json', ...extra }
}

async function pmJson(
  credential: QualysCredential,
  request: QualysRequest,
  signal?: AbortSignal
): Promise<unknown> {
  return readQualysJson(await sendQualysRequest(credential, request, signal), signal)
}

function userName(value: unknown): string | null {
  const user = toRecord(toRecord(value).user)
  return text(user.name)
}

function jobSummary(job: Record<string, unknown>) {
  return {
    id: text(job.id),
    name: text(job.name),
    type: text(job.type),
    status: text(job.status),
    platform: text(job.platform),
    scheduleType: text(job.scheduleType),
    isRecurring: bool(job.isRecurring),
    startDateTime: text(job.startDateTime),
    lastScheduleDateTime: job.lastScheduleDateTime ?? null,
    nextScheduleDateTime: job.nextScheduleDateTime ?? null,
    timezone: text(job.timezone),
    timezoneType: text(job.timezoneType),
    assetCount: num(job.assetCount),
    applicableAssetCount: num(job.applicableAssetCount),
    taggedAssetCount: num(job.taggedAssetCount),
    patchCount: num(job.patchCount),
    createdBy: userName(job.created),
    createdDate: num(toRecord(job.created).date),
  }
}

/** One page of Patch Management jobs for a platform, from the job summary list. */
export async function listQualysPmJobs(
  credential: QualysCredential,
  input: { platform: QualysPmPlatform; filter?: string; pageNumber?: number; pageSize?: number },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const jobs = records(
    await pmJson(
      credential,
      pmRequest('GET', '/pm/v1/deploymentjobs/summary', {
        query: { platform: input.platform, filter: input.filter, pageNumber, pageSize },
      }),
      signal
    )
  ).map(jobSummary)
  return { pageNumber, pageSize, jobs, count: jobs.length }
}

/** One Patch Management job's definition: its targets, approved patches and schedule. */
export async function getQualysPmJob(
  credential: QualysCredential,
  jobId: string,
  signal?: AbortSignal
) {
  const job = toRecord(
    await pmJson(
      credential,
      pmRequest('GET', `/pm/v1/deploymentjob/${pathId(jobId, 'Job ID')}`),
      signal
    )
  )
  return {
    job: {
      ...jobSummary(job),
      description: text(job.description),
      recurring: bool(job.recurring),
      timeout: num(job.timeout),
      timeoutUnit: text(job.timeoutUnit),
      assetIds: normalizeStringArray(job.assetIds),
      assetTagIds: normalizeStringArray(job.assetTagIds),
      exclusionAssetIds: normalizeStringArray(job.exclusionAssetIds),
      exclusionTagIds: normalizeStringArray(job.exclusionTagIds),
      approvedPatches: normalizeStringArray(job.approvedPatches),
      dynamicPatchesQQL: text(job.dynamicPatchesQQL),
      continueOnPatchFailure: bool(job.continueOnPatchFailure),
      completionPercent: num(job.completionPercent),
      createdBy: userName(job.createdBy),
      createdDate: num(toRecord(job.createdBy).date),
    },
  }
}

/** The runs of a job, as Qualys lists them (newest first in the documented sample). */
export async function listQualysPmJobRuns(
  credential: QualysCredential,
  input: { jobId: string },
  signal?: AbortSignal
) {
  const runs = records(
    await pmJson(
      credential,
      pmRequest('GET', `/pm/v1/deploymentjob/${pathId(input.jobId, 'Job ID')}/runs`),
      signal
    )
  ).map((run) => ({
    jobInstanceId: num(run.jobInstanceId),
    scheduledDateTime: text(run.scheduledDateTime),
    timezoneType: text(run.timezoneType),
  }))
  return { runs, count: runs.length }
}

/** The fields Patch Management and mitigation job results share for one device. */
function deviceResultBase(entry: Record<string, unknown>) {
  const asset = toRecord(entry.asset)
  const status = text(entry.status)
  return {
    asset: {
      id: text(asset.id),
      name: text(asset.name),
      operatingSystem: text(asset.operatingSystem),
      lastLoggedOnUser: text(asset.lastLoggedOnUser),
      tagIds: listField(asset.tags, 'id'),
      addresses: listField(asset.interfaces, 'address'),
    },
    status,
    statusLabel: jobResultStatusLabel(status),
    statusCode: text(entry.statusCode) ?? num(entry.statusCode)?.toString() ?? null,
    startDateTime: num(entry.startDateTime),
    endDateTime: num(entry.endDateTime),
    statusDateTime: num(entry.statusDateTime),
    scanDateTime: num(entry.scanDateTime),
    failedActionsCount: num(entry.failedActionsCount),
    successfulActionsCount: num(entry.successfulActionsCount),
    skippedActionsCount: num(entry.skippedActionsCount),
    osIdentifier: text(entry.osIdentifier),
  }
}

function deviceResult(entry: Record<string, unknown>) {
  const base = deviceResultBase(entry)
  const asset = toRecord(entry.asset)
  return {
    ...base,
    asset: {
      ...base.asset,
      installedPatches: num(asset.installedPatches),
      failedPatches: num(asset.failedPatches),
      supersededPatches: num(asset.supersededPatches),
      notApplicablePatches: num(asset.notApplicablePatches),
      skippedPatches: num(asset.skipPatchCount),
      pendingReboot: num(asset.pendingReboot),
    },
    jobSentOn: num(entry.jobSentOn),
    installed: normalizeStringArray(entry.installed),
    failed: normalizeStringArray(entry.failed),
    superseded: normalizeStringArray(entry.superseded),
    notApplicable: normalizeStringArray(entry.notApplicable),
    jobInstanceId: num(entry.jobInstanceId),
    runId: num(entry.runId),
    pendingForRebootInAnotherJob: bool(entry.pendingForRebootInAnotherJob),
    pendingForRebootInAnotherJobName: text(entry.pendingForRebootInAnotherJobName),
  }
}

/** The job and paging fields around a page of device results. */
function jobResultsPage<T>(
  body: Record<string, unknown>,
  page: { pageNumber: number; pageSize: number },
  assets: T[]
) {
  return {
    jobId: text(body.id),
    jobName: text(body.name),
    assetCount: num(body.assetCount),
    createdBy: text(body.createdBy),
    createdOn: num(body.createdOn),
    ...page,
    assets,
    count: assets.length,
  }
}

/** Per-device results of one run of a job; without a run id Qualys returns the latest run. */
export async function getQualysPmJobResults(
  credential: QualysCredential,
  input: {
    jobId: string
    jobInstanceId?: number
    filter?: string
    sort?: string
    pageNumber?: number
    pageSize?: number
  },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const body = toRecord(
    await pmJson(
      credential,
      pmRequest(
        'GET',
        `/pm/v1/deploymentjob/${pathId(input.jobId, 'Job ID')}/deploymentjobresult/summary`,
        {
          query: {
            jobinstanceId: input.jobInstanceId,
            filter: input.filter,
            sort: input.sort,
            pageNumber,
            pageSize,
          },
        }
      ),
      signal
    )
  )
  return {
    ...jobResultsPage(body, { pageNumber, pageSize }, records(body.assets).map(deviceResult)),
    patchCount: num(body.patchCount),
  }
}

/**
 * Asks Qualys to build a job's progress report, the CSV with per-patch results. It creates an
 * object in Qualys and counts against the report budget of 10 calls per hour.
 */
export async function createQualysPmJobProgressReport(
  credential: QualysCredential,
  input: { jobId: string; jobInstanceId?: number; includeActionReport?: boolean },
  signal?: AbortSignal
) {
  const body = toRecord(
    await pmJson(
      credential,
      pmRequest('POST', `/pm/v2/report/jobprogress/${pathId(input.jobId, 'Job ID')}`, {
        json: {
          reportFormat: 'CSV',
          includeActionReport: input.includeActionReport ?? false,
          ...(input.jobInstanceId === undefined ? {} : { jobInstanceId: input.jobInstanceId }),
        },
      }),
      signal
    )
  )
  const reportId = text(body.reportId)
  if (!reportId) throw new QualysOperationError(502, 'Qualys did not return a report ID')
  return { reportId }
}

/** The reports generated recently, newest first, with the status Qualys gives each. */
export async function listQualysPmReports(
  credential: QualysCredential,
  input: { limit?: number },
  signal?: AbortSignal
) {
  const reports = records(
    await pmJson(
      credential,
      pmRequest('GET', '/pm/v2/reports', { query: { limit: input.limit ?? 20 } }),
      signal
    )
  ).map((report) => ({
    reportId: text(report.reportId),
    type: text(report.type),
    name: text(report.name),
    description: text(report.description),
    status: num(report.status),
    platform: text(report.platform),
    query: text(report.queryHavingQuery),
    createdDate: num(report.createdDate),
    expirationDate: num(report.expirationDate),
    fileSize: text(report.fileSize),
  }))
  return { reports, count: reports.length }
}

type QualysReportEncoding = 'gzip' | 'zip' | 'none'

/** Gzip starts `1f 8b` and zip `50 4b`; the docs show a `.csv.gz` sample and a zip in the UI. */
function reportEncoding(buffer: Buffer): QualysReportEncoding {
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) return 'gzip'
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return 'zip'
  return 'none'
}

function reportTooLarge(): QualysOperationError {
  return new QualysOperationError(413, 'The Qualys report is larger than Sim downloads (50 MB)')
}

function damagedReport(): QualysOperationError {
  return new QualysOperationError(502, 'Qualys sent a report file that could not be decompressed')
}

/** The CSV inside a zipped report, inflated through a counting sink so a lying header cannot overrun. */
async function unzipReport(buffer: Buffer, signal?: AbortSignal): Promise<Buffer> {
  const stats = readZipCentralDirectoryStats(buffer)
  if (!stats || stats.entryCount > MAX_REPORT_ARCHIVE_ENTRIES) {
    throw new QualysOperationError(502, 'The Qualys report is not a readable zip file')
  }
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw damagedReport()
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir)
  const csv =
    entries.find((entry) => entry.name.toLowerCase().endsWith('.csv')) ??
    (entries.length === 1 ? entries[0] : undefined)
  if (!csv) throw new QualysOperationError(502, 'The Qualys report archive holds no CSV file')
  const declared = declaredUncompressedSize(csv)
  if (declared !== undefined && declared > MAX_REPORT_BYTES) throw reportTooLarge()
  try {
    return await readNodeStreamToBufferWithLimit(csv.nodeStream('nodebuffer'), {
      maxBytes: MAX_REPORT_BYTES,
      label: 'Qualys report',
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    throw isPayloadSizeLimitError(error) ? reportTooLarge() : damagedReport()
  }
}

async function decodeReport(
  buffer: Buffer,
  encoding: QualysReportEncoding,
  signal?: AbortSignal
): Promise<Buffer> {
  if (encoding === 'zip') return unzipReport(buffer, signal)
  if (encoding !== 'gzip') return buffer
  try {
    return await gunzipAsync(buffer, { maxOutputLength: MAX_REPORT_BYTES })
  } catch (error) {
    throw error instanceof RangeError ? reportTooLarge() : damagedReport()
  }
}

/** Downloads a Ready report as a CSV file, decompressing it when Qualys sends it gzipped. */
export async function downloadQualysPmReport(
  credential: QualysCredential,
  input: { reportId: string },
  signal?: AbortSignal
): Promise<InternalToolFileResult> {
  const reportId = pathId(input.reportId, 'Report ID')
  const response = await sendQualysRequest(
    credential,
    { service: 'pm', method: 'GET', path: `/pm/v1/report/${reportId}/download`, accept: '*/*' },
    signal
  )
  if ((response.headers.get('content-type') ?? '').includes('json')) {
    await response.body?.cancel()
    throw new QualysOperationError(
      502,
      'Qualys returned a JSON reply instead of the report file. Check that the report is Ready with List Reports.'
    )
  }
  let buffer: Buffer
  try {
    buffer = await readResponseToBufferWithLimit(response, {
      maxBytes: MAX_REPORT_BYTES,
      label: 'Qualys report',
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) throw reportTooLarge()
    throw error
  }
  const encoding = reportEncoding(buffer)
  const csv = await decodeReport(buffer, encoding, signal)
  if (csv.subarray(0, 5).toString('latin1') === '%PDF-') {
    throw new QualysOperationError(
      502,
      'Qualys returned this report as a PDF. Request a new one with Create Job Progress Report, which asks for CSV.'
    )
  }
  const name = `qualys-report-${reportId}.csv`
  return createInternalToolFileResult({ buffer: csv, name, mimeType: 'text/csv' }, (file) => ({
    success: true,
    output: {
      file,
      reportId,
      name,
      size: file.size,
      compression: encoding,
      reasonCodes: QUALYS_PATCH_FAILURE_REASONS,
    },
  }))
}

function patchDetails(patch: Record<string, unknown>) {
  return {
    id: text(patch.id) ?? text(patch.patchId),
    title: text(patch.title),
    vendor: text(patch.vendor),
    vendorSeverity: text(patch.vendorSeverity),
    category: text(patch.category),
    type: text(patch.type),
    platform: text(patch.platform),
    kb: text(patch.kb),
    bulletin: text(patch.bulletin),
    isSecurity: bool(patch.isSecurity),
    rebootRequired: bool(patch.rebootRequired),
    isSuperseded: bool(patch.isSuperseded),
    isRollback: bool(patch.isRollback),
    isFeatureUpdate: bool(patch.isFeatureUpdate),
    enabled: bool(patch.enabled),
    downloadMethod: text(patch.downloadMethod),
    qid: idTexts(patch.qid),
    cve: normalizeStringArray(patch.cve),
    appFamily: normalizeStringArray(patch.appFamily),
    product: normalizeStringArray(patch.product),
    architecture: normalizeStringArray(patch.architecture),
    supersedes: normalizeStringArray(patch.supersedes),
    supersededBy: normalizeStringArray(patch.supersededBy),
    vendorLink: text(patch.vendorlink),
    publishedDate: num(patch.publishedDate),
    modifiedDate: num(patch.modifiedDate),
    qualysPublishedDate: num(patch.qualysPublishedDate),
  }
}

/** Catalog details for given patch IDs, such as the failed patch IDs from job results. */
export async function getQualysPmPatches(
  credential: QualysCredential,
  input: { patchIds: string[]; platform?: QualysPmPlatform },
  signal?: AbortSignal
) {
  const patches = records(
    await pmJson(
      credential,
      pmRequest('POST', '/pm/v1/patchcatalog/patches', {
        query: { platform: input.platform ?? 'Windows' },
        json: { patchUuid: input.patchIds.map((id) => pathId(id, 'Patch ID')) },
      }),
      signal
    )
  ).map(patchDetails)
  return { patches, count: patches.length }
}

/** The `key` field of each record in a JSON array, skipping records without one. */
function listField(value: unknown, key: string): string[] {
  return records(value)
    .map((item) => text(item[key]))
    .filter((field): field is string => field !== null)
}

/**
 * Patch IDs from a device's patch list. Qualys documents `missingPatches` as `{id}` records and
 * `installedPatches` as plain ID strings, so each list accepts both.
 */
function patchIdList(value: unknown): string[] {
  return toArray(value).flatMap((item) => idTexts([isRecordLike(item) ? item.id : item]))
}

/** One page of Patch Management devices with their missing and installed patch IDs. */
export async function listQualysPmAssets(
  credential: QualysCredential,
  input: {
    platform?: QualysPmPlatform
    query?: string
    havingQuery?: string
    sort?: string
    pageNumber?: number
    pageSize?: number
  },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const assets = records(
    await pmJson(
      credential,
      pmRequest('GET', '/pm/v1/assets', {
        query: {
          platform: input.platform ?? 'Windows',
          query: input.query,
          havingQuery: input.havingQuery,
          sort: input.sort,
          pageNumber,
          pageSize,
        },
      }),
      signal
    )
  ).map((asset) => ({
    id: text(asset.id),
    name: text(asset.name),
    operatingSystem: text(asset.operatingSystem),
    osIdentifier: text(asset.osIdentifier),
    platform: text(asset.platform),
    architecture: text(asset.architecture),
    lastLoggedOnUser: text(asset.lastLoggedOnUser),
    assetStatus: text(asset.assetStatus),
    scanStatus: text(asset.scanStatus),
    statusCode: num(asset.statusCode)?.toString() ?? text(asset.statusCode),
    statusDateTime: num(asset.statusDateTime),
    scanDateTime: num(asset.scanDateTime),
    agentVersion: text(asset.agentVersion),
    hardwareManufacturer: text(toRecord(asset.hardware).manufacturer),
    hardwareModel: text(toRecord(asset.hardware).model),
    addresses: listField(asset.interfaces, 'address'),
    tagIds: listField(asset.tags, 'id'),
    activatedModules: normalizeStringArray(asset.activatedModules),
    missingCount: num(asset.missingCount),
    installedCount: num(asset.installedCount),
    missingPatches: patchIdList(asset.missingPatches),
    installedPatches: patchIdList(asset.installedPatches),
  }))
  return { pageNumber, pageSize, assets, count: assets.length }
}

/** One page of patches with how many devices miss or have each. */
export async function listQualysPmPatches(
  credential: QualysCredential,
  input: {
    platform?: QualysPmPlatform
    query?: string
    havingQuery?: string
    sort?: string
    pageNumber?: number
    pageSize?: number
  },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const patches = records(
    await pmJson(
      credential,
      pmRequest('GET', '/pm/v1/patches', {
        query: {
          platform: input.platform ?? 'Windows',
          query: input.query,
          havingQuery: input.havingQuery,
          sort: input.sort,
          pageNumber,
          pageSize,
        },
      }),
      signal
    )
  ).map((patch) => ({
    ...patchDetails(patch),
    missingCount: num(patch.missingCount),
    installedCount: num(patch.installedCount),
  }))
  return { pageNumber, pageSize, patches, count: patches.length }
}

/** Which patches remediate each given device and QID pair. */
export async function getQualysPmRemediationInsights(
  credential: QualysCredential,
  input: { pairs: { assetId: number; qid: number }[] },
  signal?: AbortSignal
) {
  const insights = records(
    await pmJson(
      credential,
      pmRequest('POST', '/pm/v1/remediation/insights', {
        json: input.pairs.map((pair) => ({ assetId: pair.assetId, qid: pair.qid })),
      }),
      signal
    )
  ).map((insight) => ({
    qid: num(insight.qid),
    qidTitle: text(insight.qidTitle),
    assetId: num(insight.assetId),
    assetUuid: text(insight.assetUUID),
    assetName: text(insight.assetName),
    assetPlatform: text(insight.assetPlatform),
    assetOperatingSystem: text(insight.assetOperatingSystem),
    assetLicenseStatus: text(insight.assetLicenseStatus),
    statusMessage: text(insight.statusMessage),
    patches: records(insight.patches).map((patch) => ({
      id: text(patch.qualysPatchId),
      title: text(patch.patchTitle),
      category: text(patch.category),
      vendorSeverity: text(patch.vendorSeverity),
      kb: text(patch.kb),
      bulletin: text(patch.bulletin),
      associatedQids: idTexts(patch.associatedQIDs),
      cve: normalizeStringArray(patch.cve),
      downloadMethod: text(patch.downloadMethod),
    })),
  }))
  return { insights, count: insights.length }
}

/** One page of mitigation jobs, the fixes applied without a patch. */
export async function listQualysMitigationJobs(
  credential: QualysCredential,
  input: {
    platform: QualysPmPlatform
    filter?: string
    sort?: string
    pageNumber?: number
    pageSize?: number
  },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const jobs = records(
    await pmJson(
      credential,
      pmRequest('GET', '/mtg/v1/deploymentjobs', {
        query: {
          platform: input.platform,
          filter: input.filter,
          sort: input.sort,
          pageNumber,
          pageSize,
        },
      }),
      signal
    )
  ).map((job) => ({
    ...jobSummary(job),
    subCategory: text(job.subCategory),
    mitigationActionCount: num(job.mitigationActionCount),
  }))
  return { pageNumber, pageSize, jobs, count: jobs.length }
}

/**
 * Per-device results of a mitigation job. Qualys documents no run selector for mitigation
 * jobs, so this returns what the summary call returns.
 */
export async function getQualysMitigationJobResults(
  credential: QualysCredential,
  input: { jobId: string; query?: string; sort?: string; pageNumber?: number; pageSize?: number },
  signal?: AbortSignal
) {
  const pageNumber = input.pageNumber ?? 0
  const pageSize = input.pageSize ?? 10
  const body = toRecord(
    await pmJson(
      credential,
      pmRequest(
        'POST',
        `/mtg/v1/deploymentjob/${pathId(input.jobId, 'Job ID')}/deploymentjobresult/summary`,
        {
          query: { sort: input.sort, pageNumber, pageSize },
          json: input.query ? { query: input.query } : {},
        }
      ),
      signal
    )
  )
  const assets = records(body.assets).map((entry) => ({
    ...deviceResultBase(entry),
    partialActionsCount: num(entry.partialActionsCount),
    jobInstanceId: num(toRecord(entry.asset).jobInstanceId),
  }))
  return jobResultsPage(body, { pageNumber, pageSize }, assets)
}
