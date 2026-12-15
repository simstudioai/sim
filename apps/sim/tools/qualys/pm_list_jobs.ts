import { QUALYS_PAGE_OUTPUTS, QUALYS_PM_JOB_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysListJobsParams, QualysListJobsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmListJobsTool: InternalToolConfig<
  QualysListJobsParams,
  QualysListJobsResponse
> = {
  id: 'qualys_pm_list_jobs',
  name: 'Qualys List Patch Jobs',
  description:
    'List Qualys Patch Management deployment jobs for one platform, one page at a time, with status, schedule and device and patch counts.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Windows or Linux (default Windows). Patch Management has no Mac API; Macs show up in host detections and asset inventory only.',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'QQL filter on jobs, for example status:Completed or tags.name:"cloud agent"',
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
      operation: 'qualys_pm_list_jobs',
      accessToken: params.accessToken,
      domain: params.domain,
      platform: params.platform,
      filter: params.filter,
      pageNumber: params.pageNumber,
      pageSize: params.pageSize,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListJobsResponse>(
    'Failed to list Qualys patch jobs'
  ),

  outputs: {
    jobs: {
      type: 'array',
      description: 'Jobs in this page',
      items: { type: 'object', properties: QUALYS_PM_JOB_OUTPUT_PROPERTIES },
    },
    ...QUALYS_PAGE_OUTPUTS,
  },
}
