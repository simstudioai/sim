import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRListJobsParams, BambooHRListJobsResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListJobsTool: ToolConfig<BambooHRListJobsParams, BambooHRListJobsResponse> = {
  id: 'bamboohr_list_jobs',
  name: 'BambooHR List Jobs',
  description: 'List BambooHR job openings and their applicant counts.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    statusGroups: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated: ALL, DRAFT_AND_OPEN, Open, Filled, Draft, Deleted, On Hold, Canceled. Defaults to all but deleted',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'count, title, lead, created, or status',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ASC or DESC',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/applicant_tracking/jobs', {
        statusGroups: params.statusGroups?.trim(),
        sortBy: params.sortBy?.trim(),
        sortOrder: params.sortOrder?.trim(),
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      jobs: toArray(await response.json())
        .map(toRecord)
        .map((job) => ({
          id: bambooHRIdOrNull(job.id),
          title: toStringOrNull(toRecord(job.title).label),
          status: toStringOrNull(toRecord(job.status).label),
          postedDate: toStringOrNull(job.postedDate),
          newApplicants: toNumberOrNull(job.newApplicantsCount),
          activeApplicants: toNumberOrNull(job.activeApplicantsCount),
          totalApplicants: toNumberOrNull(job.totalApplicantsCount),
          postingUrl: toStringOrNull(job.postingUrl),
        })),
    },
  }),

  outputs: {
    jobs: {
      type: 'array',
      description: 'Job openings',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Job ID', nullable: true },
          title: { type: 'string', description: 'Job title', nullable: true },
          status: { type: 'string', description: 'Status', nullable: true },
          postedDate: { type: 'string', description: 'When it was posted', nullable: true },
          newApplicants: { type: 'number', description: 'New applicants', nullable: true },
          activeApplicants: { type: 'number', description: 'Active applicants', nullable: true },
          totalApplicants: { type: 'number', description: 'All applicants', nullable: true },
          postingUrl: { type: 'string', description: 'Public posting URL', nullable: true },
        },
      },
    },
  },
}
