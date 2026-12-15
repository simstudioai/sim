import { QUALYS_PAGE_OUTPUTS, QUALYS_PM_JOB_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type {
  QualysListMitigationJobsParams,
  QualysListMitigationJobsResponse,
} from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysMtgListJobsTool: InternalToolConfig<
  QualysListMitigationJobsParams,
  QualysListMitigationJobsResponse
> = {
  id: 'qualys_mtg_list_jobs',
  name: 'Qualys List Mitigation Jobs',
  description:
    'List Qualys mitigation jobs (configuration changes that reduce risk where no patch exists) for one platform, one page at a time.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Windows or Linux (default Windows)',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'QQL filter on jobs, for example status: Completed',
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
      operation: 'qualys_mtg_list_jobs',
      accessToken: params.accessToken,
      domain: params.domain,
      platform: params.platform,
      filter: params.filter,
      sort: params.sort,
      pageNumber: params.pageNumber,
      pageSize: params.pageSize,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListMitigationJobsResponse>(
    'Failed to list Qualys mitigation jobs'
  ),

  outputs: {
    jobs: {
      type: 'array',
      description: 'Jobs in this page',
      items: {
        type: 'object',
        properties: {
          ...QUALYS_PM_JOB_OUTPUT_PROPERTIES,
          subCategory: {
            type: 'string',
            nullable: true,
            description: 'Mitigation job subcategory',
          },
          mitigationActionCount: {
            type: 'number',
            nullable: true,
            description: 'Mitigation actions in the job',
          },
        },
      },
    },
    ...QUALYS_PAGE_OUTPUTS,
  },
}
