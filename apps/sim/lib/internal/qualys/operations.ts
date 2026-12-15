import type { QualysCredential } from '@/lib/internal/qualys/client'
import { countQualysAssets, getQualysAsset, searchQualysAssets } from '@/lib/internal/qualys/csam'
import {
  createQualysPmJobProgressReport,
  downloadQualysPmReport,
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
import type { QualysOperationInput } from '@/lib/internal/qualys/schema'
import {
  getQualysCveScores,
  getQualysKbVulnerabilities,
  listQualysHostDetections,
  listQualysHosts,
} from '@/lib/internal/qualys/vmdr'

/** Runs one validated Qualys operation against the credential's platform. */
export async function executeQualysOperation(
  input: QualysOperationInput,
  signal?: AbortSignal
): Promise<unknown> {
  const credential: QualysCredential = { accessToken: input.accessToken, domain: input.domain }
  switch (input.operation) {
    case 'qualys_pm_list_jobs': {
      const jobs = await listQualysPmJobs(credential, input, signal)
      return {
        jobs,
        pageNumber: input.pageNumber ?? 0,
        pageSize: input.pageSize ?? 10,
        count: jobs.length,
      }
    }
    case 'qualys_pm_get_job':
      return { job: await getQualysPmJob(credential, input.jobId, signal) }
    case 'qualys_pm_list_job_runs':
      return listQualysPmJobRuns(credential, input, signal)
    case 'qualys_pm_get_job_results':
      return getQualysPmJobResults(credential, input, signal)
    case 'qualys_pm_create_job_progress_report':
      return createQualysPmJobProgressReport(credential, input, signal)
    case 'qualys_pm_list_reports':
      return listQualysPmReports(credential, input, signal)
    case 'qualys_pm_download_report':
      return downloadQualysPmReport(credential, input, signal)
    case 'qualys_pm_get_patches':
      return getQualysPmPatches(credential, input, signal)
    case 'qualys_pm_list_assets':
      return listQualysPmAssets(credential, input, signal)
    case 'qualys_pm_list_patches':
      return listQualysPmPatches(credential, input, signal)
    case 'qualys_pm_get_remediation_insights':
      return getQualysPmRemediationInsights(credential, input, signal)
    case 'qualys_mtg_list_jobs':
      return listQualysMitigationJobs(credential, input, signal)
    case 'qualys_mtg_get_job_results':
      return getQualysMitigationJobResults(credential, input, signal)
    case 'qualys_list_host_detections':
      return listQualysHostDetections(credential, input, signal)
    case 'qualys_list_hosts':
      return listQualysHosts(credential, input, signal)
    case 'qualys_get_kb_vulnerabilities':
      return getQualysKbVulnerabilities(credential, input, signal)
    case 'qualys_get_cve_scores':
      return getQualysCveScores(credential, input, signal)
    case 'qualys_search_assets':
      return searchQualysAssets(credential, { ...input, operation: input.filterOperation }, signal)
    case 'qualys_count_assets':
      return countQualysAssets(credential, { ...input, operation: input.filterOperation }, signal)
    case 'qualys_get_asset':
      return getQualysAsset(credential, input, signal)
  }
}
