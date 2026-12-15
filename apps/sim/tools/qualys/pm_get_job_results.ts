import {
  QUALYS_PM_DEVICE_RESULT_OUTPUT_PROPERTIES,
  qualysJobResultsOutputs,
} from '@/tools/qualys/outputs'
import type { QualysGetJobResultsParams, QualysGetJobResultsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmGetJobResultsTool: InternalToolConfig<
  QualysGetJobResultsParams,
  QualysGetJobResultsResponse
> = {
  id: 'qualys_pm_get_job_results',
  name: 'Qualys Get Patch Job Results',
  description:
    'Get per-device results of a Qualys Patch Management job run, one page at a time: which patches installed, failed or were skipped on each device, with each status explained.',
  version: '1.0.0',
  effect: 'read',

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
      description: 'Run to read, from List Patch Job Runs (default: the latest run)',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'QQL filter on device results, for example status: Completed',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as JSON, for example [{"status":"asc"}]',
    },
    pageNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page to return, counting from 0 (default 0)',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rows per page, 1 to 1000 (default 10)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_get_job_results',
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
      jobInstanceId: params.jobInstanceId,
      filter: params.filter,
      sort: params.sort,
      pageNumber: params.pageNumber,
      pageSize: params.pageSize,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysGetJobResultsResponse>(
    'Failed to get Qualys patch job results'
  ),

  outputs: {
    ...qualysJobResultsOutputs(QUALYS_PM_DEVICE_RESULT_OUTPUT_PROPERTIES),
    patchCount: { type: 'number', nullable: true, description: 'Patches in the job' },
  },
}
