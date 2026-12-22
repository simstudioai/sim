import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  QualysCreateJobProgressReportParams,
  QualysCreateJobProgressReportResponse,
} from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmCreateJobProgressReportTool: InternalToolConfig<
  QualysCreateJobProgressReportParams,
  QualysCreateJobProgressReportResponse
> = {
  id: 'qualys_pm_create_job_progress_report',
  name: 'Qualys Create Job Progress Report',
  description:
    'Ask Qualys to build a CSV job progress report for a Patch Management job; it is the only place per-patch failure reason codes appear. Qualys allows this call only 10 times an hour for the whole subscription. Call it once per job run, wait several minutes, then call Download Report once. Never poll or retry it in a loop.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    jobId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Patch Management job ID, from List Patch Jobs',
    },
    jobInstanceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Run to report on, from List Patch Job Runs (default: the latest run)',
    },
    includeActionReport: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include pre- and post-patch action results',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
      jobInstanceId: params.jobInstanceId,
      includeActionReport: params.includeActionReport,
    }),
  },

  outputs: {
    reportId: {
      type: 'string',
      description: 'Report ID; pass it to Download Report once it is ready',
    },
  },
}
