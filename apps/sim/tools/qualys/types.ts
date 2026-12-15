import type { QualysCredential } from '@/lib/internal/qualys/client'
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
import type { ToolResponse } from '@/tools/types'

/** A Qualys tool response whose output is what the in-process operation returns. */
interface QualysResponse<T extends Record<string, unknown>> extends ToolResponse {
  output: T
}

type Result<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>

export interface QualysListJobsParams extends QualysCredential {
  platform?: string
  filter?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListJobsResponse = QualysResponse<Result<typeof listQualysPmJobs>>

export interface QualysGetJobParams extends QualysCredential {
  jobId: string
}

export type QualysGetJobResponse = QualysResponse<Result<typeof getQualysPmJob>>

export interface QualysListJobRunsParams extends QualysCredential {
  jobId: string
}

export type QualysListJobRunsResponse = QualysResponse<Result<typeof listQualysPmJobRuns>>

export interface QualysGetJobResultsParams extends QualysCredential {
  jobId: string
  jobInstanceId?: number
  filter?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysGetJobResultsResponse = QualysResponse<Result<typeof getQualysPmJobResults>>

export interface QualysCreateJobProgressReportParams extends QualysCredential {
  jobId: string
  jobInstanceId?: number
  includeActionReport?: boolean
}

export type QualysCreateJobProgressReportResponse = QualysResponse<
  Result<typeof createQualysPmJobProgressReport>
>

export interface QualysListReportsParams extends QualysCredential {
  limit?: number
}

export type QualysListReportsResponse = QualysResponse<Result<typeof listQualysPmReports>>

export interface QualysDownloadReportParams extends QualysCredential {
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

export interface QualysGetPatchesParams extends QualysCredential {
  patchIds: string[] | string
  platform?: string
}

export type QualysGetPatchesResponse = QualysResponse<Result<typeof getQualysPmPatches>>

export interface QualysListAssetsParams extends QualysCredential {
  platform?: string
  query?: string
  havingQuery?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListAssetsResponse = QualysResponse<Result<typeof listQualysPmAssets>>

export interface QualysListPatchesParams extends QualysCredential {
  platform?: string
  query?: string
  havingQuery?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListPatchesResponse = QualysResponse<Result<typeof listQualysPmPatches>>

export interface QualysGetRemediationInsightsParams extends QualysCredential {
  pairs: { assetId: number; qid: number }[] | string
}

export type QualysGetRemediationInsightsResponse = QualysResponse<
  Result<typeof getQualysPmRemediationInsights>
>

export interface QualysListMitigationJobsParams extends QualysCredential {
  platform?: string
  filter?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysListMitigationJobsResponse = QualysResponse<
  Result<typeof listQualysMitigationJobs>
>

export interface QualysGetMitigationJobResultsParams extends QualysCredential {
  jobId: string
  query?: string
  sort?: string
  pageNumber?: number
  pageSize?: number
}

export type QualysGetMitigationJobResultsResponse = QualysResponse<
  Result<typeof getQualysMitigationJobResults>
>

export interface QualysListHostDetectionsParams extends QualysListHostsParams {
  qids?: string
  severities?: string
  status?: string
  detectionUpdatedSince?: string
  includeResults?: boolean
}

export type QualysListHostDetectionsResponse = QualysResponse<
  Result<typeof listQualysHostDetections>
>

export interface QualysListHostsParams extends QualysCredential {
  hostIds?: string
  idMin?: string
  osPattern?: string
  tagNames?: string
  tagMatch?: string
  truncationLimit?: number
}

export type QualysListHostsResponse = QualysResponse<Result<typeof listQualysHosts>>

export interface QualysGetKbVulnerabilitiesParams extends QualysCredential {
  qids: string
  details?: string
}

export type QualysGetKbVulnerabilitiesResponse = QualysResponse<
  Result<typeof getQualysKbVulnerabilities>
>

export interface QualysGetCveScoresParams extends QualysCredential {
  cves: string
  details?: string
}

export type QualysGetCveScoresResponse = QualysResponse<Result<typeof getQualysCveScores>>

export interface QualysSearchAssetsParams extends QualysCredential {
  filters?: QualysAssetFilter[] | string
  filterOperation?: string
  pageSize?: number
  lastSeenAssetId?: string
  includeSoftware?: boolean
}

export type QualysSearchAssetsResponse = QualysResponse<Result<typeof searchQualysAssets>>

export interface QualysCountAssetsParams extends QualysCredential {
  filters?: QualysAssetFilter[] | string
  filterOperation?: string
}

export type QualysCountAssetsResponse = QualysResponse<Result<typeof countQualysAssets>>

export interface QualysGetAssetParams extends QualysCredential {
  assetId: string
  includeSoftware?: boolean
}

export type QualysGetAssetResponse = QualysResponse<Result<typeof getQualysAsset>>
