import type {
  QualysCreateJobProgressReportParams,
  QualysCreateJobProgressReportResponse,
} from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmCreateJobProgressReportTool: InternalToolConfig<
  QualysCreateJobProgressReportParams,
  QualysCreateJobProgressReportResponse
> = {
  id: 'qualys_pm_create_job_progress_report',
  name: 'Qualys Create Job Progress Report',
  description:
    'Ask Qualys to build a CSV job progress report for a Patch Management job; it is the only place per-patch failure reason codes appear. Qualys documents a limit of 10 to 30 report requests an hour. Check List Reports until it is ready, then download it.',
  version: '1.0.0',
  effect: 'write',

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
      operation: 'qualys_pm_create_job_progress_report',
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
      jobInstanceId: params.jobInstanceId,
      includeActionReport: params.includeActionReport,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysCreateJobProgressReportResponse>(
    'Failed to create Qualys job progress report'
  ),

  outputs: {
    reportId: {
      type: 'string',
      description: 'Report ID; pass it to Download Report once it is ready',
    },
  },
}
