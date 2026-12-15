import type {
  countQualysAssets,
  getQualysAsset,
  QualysAssetFilter,
  searchQualysAssets,
} from '@/lib/internal/qualys/csam'
import type {
  createQualysPmJobProgressReport,
  getQualysMitigationJobResults,
  getQualysPmJob,
  getQualysPmJobResults,
  getQualysPmPatches,
  getQualysPmRemediationInsights,
  listQualysMitigationJobs,
  listQualysPmAssets,
  listQualysPmJobRuns,
  listQualysPmJobs,
  listQualysPmPatches,
  listQualysPmReports,
} from '@/lib/internal/qualys/pm'
import type { QualysPatchFailureReason } from '@/lib/internal/qualys/reference'
import type {
  getQualysCveScores,
  getQualysKbVulnerabilities,
  listQualysHostDetections,
  listQualysHosts,
} from '@/lib/internal/qualys/vmdr'
import type { UserFile } from '@/executor/types'
import type { QualysCredentialParams } from '@/tools/qualys/utils'
import type { ToolResponse } from '@/tools/types'

/** A Qualys tool response whose output is what the in-process operation returns. */
interface QualysResponse<T extends Record<string, unknown>> extends ToolResponse {
  output: T
}

type Result<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>

export interface QualysListJobsParams extends QualysCredentialParams {
  platform?: string
  filter?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListJobsResponse = QualysResponse<{
  jobs: Result<typeof listQualysPmJobs>
  pageNumber: number
  pageSize: number
  count: number
}>

export interface QualysGetJobParams extends QualysCredentialParams {
  jobId: string
}

export type QualysGetJobResponse = QualysResponse<{ job: Result<typeof getQualysPmJob> }>

export interface QualysListJobRunsParams extends QualysCredentialParams {
  jobId: string
}

export type QualysListJobRunsResponse = QualysResponse<Result<typeof listQualysPmJobRuns>>

export interface QualysGetJobResultsParams extends QualysCredentialParams {
  jobId: string
  jobInstanceId?: number
  filter?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysGetJobResultsResponse = QualysResponse<Result<typeof getQualysPmJobResults>>

export interface QualysCreateJobProgressReportParams extends QualysCredentialParams {
  jobId: string
  jobInstanceId?: number
  includeActionReport?: boolean
}

export type QualysCreateJobProgressReportResponse = QualysResponse<
  Result<typeof createQualysPmJobProgressReport>
>

export interface QualysListReportsParams extends QualysCredentialParams {
  limit?: number
}

export type QualysListReportsResponse = QualysResponse<Result<typeof listQualysPmReports>>

export interface QualysDownloadReportParams extends QualysCredentialParams {
  reportId: string
}

export type QualysDownloadReportResponse = QualysResponse<{
  file: UserFile
  reportId: string
  name: string
  size: number
  compression: 'gzip' | 'zip' | 'none'
  reasonCodes: readonly QualysPatchFailureReason[]
}>

export interface QualysGetPatchesParams extends QualysCredentialParams {
  patchIds: string[] | string
  platform?: string
}

export type QualysGetPatchesResponse = QualysResponse<Result<typeof getQualysPmPatches>>

export interface QualysListAssetsParams extends QualysCredentialParams {
  platform?: string
  query?: string
  havingQuery?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListAssetsResponse = QualysResponse<Result<typeof listQualysPmAssets>>

export interface QualysListPatchesParams extends QualysCredentialParams {
  platform?: string
  query?: string
  havingQuery?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListPatchesResponse = QualysResponse<Result<typeof listQualysPmPatches>>

export interface QualysGetRemediationInsightsParams extends QualysCredentialParams {
  pairs: { assetId: number; qid: number }[] | string
}

export type QualysGetRemediationInsightsResponse = QualysResponse<
  Result<typeof getQualysPmRemediationInsights>
>

export interface QualysListMitigationJobsParams extends QualysCredentialParams {
  platform?: string
  filter?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListMitigationJobsResponse = QualysResponse<
  Result<typeof listQualysMitigationJobs>
>

export interface QualysGetMitigationJobResultsParams extends QualysCredentialParams {
  jobId: string
  query?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysGetMitigationJobResultsResponse = QualysResponse<
  Result<typeof getQualysMitigationJobResults>
>

export interface QualysListHostDetectionsParams extends QualysCredentialParams {
  qids?: string
  severities?: string
  status?: string
  detectionUpdatedSince?: string
  osPattern?: string
  hostIds?: string
  idMin?: string
  tagNames?: string
  tagMatch?: string
  includeResults?: boolean
  truncationLimit?: number
}

export type QualysListHostDetectionsResponse = QualysResponse<
  Result<typeof listQualysHostDetections>
>

export interface QualysListHostsParams extends QualysCredentialParams {
  ids?: string
  idMin?: string
  osPattern?: string
  tagNames?: string
  tagMatch?: string
  truncationLimit?: number
}

export type QualysListHostsResponse = QualysResponse<Result<typeof listQualysHosts>>

export interface QualysGetKbVulnerabilitiesParams extends QualysCredentialParams {
  qids: string
  details?: string
}

export type QualysGetKbVulnerabilitiesResponse = QualysResponse<
  Result<typeof getQualysKbVulnerabilities>
>

export interface QualysGetCveScoresParams extends QualysCredentialParams {
  cves: string
  details?: string
}

export type QualysGetCveScoresResponse = QualysResponse<Result<typeof getQualysCveScores>>

export interface QualysSearchAssetsParams extends QualysCredentialParams {
  filters?: QualysAssetFilter[] | string
  filterOperation?: string
  pageSize?: number
  lastSeenAssetId?: string
  includeSoftware?: boolean
}

export type QualysSearchAssetsResponse = QualysResponse<Result<typeof searchQualysAssets>>

export interface QualysCountAssetsParams extends QualysCredentialParams {
  filters?: QualysAssetFilter[] | string
  filterOperation?: string
}

export type QualysCountAssetsResponse = QualysResponse<Result<typeof countQualysAssets>>

export interface QualysGetAssetParams extends QualysCredentialParams {
  assetId: string
  includeSoftware?: boolean
}

export type QualysGetAssetResponse = QualysResponse<Result<typeof getQualysAsset>>
