import type { QualysListJobRunsParams, QualysListJobRunsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmListJobRunsTool: InternalToolConfig<
  QualysListJobRunsParams,
  QualysListJobRunsResponse
> = {
  id: 'qualys_pm_list_job_runs',
  name: 'Qualys List Patch Job Runs',
  description:
    "List the runs of a Qualys Patch Management job. Pass a run's jobInstanceId to Get Patch Job Results to read that run.",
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
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_pm_list_job_runs',
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListJobRunsResponse>(
    'Failed to list Qualys patch job runs'
  ),

  outputs: {
    runs: {
      type: 'array',
      description: 'Runs of the job',
      items: {
        type: 'object',
        properties: {
          jobInstanceId: { type: 'number', nullable: true, description: 'Run ID' },
          scheduledDateTime: {
            type: 'string',
            nullable: true,
            description: 'When the run was scheduled',
          },
          timezoneType: {
            type: 'string',
            nullable: true,
            description: 'Time zone basis of the schedule',
          },
        },
      },
    },
    count: { type: 'number', description: 'Runs returned' },
  },
}
