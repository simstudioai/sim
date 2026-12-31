import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListApplicationsParams,
  BambooHRListApplicationsResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  mapBambooHRApplication,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListApplicationsTool: ToolConfig<
  BambooHRListApplicationsParams,
  BambooHRListApplicationsResponse
> = {
  id: 'bamboohr_list_applications',
  name: 'BambooHR List Applications',
  description: 'List BambooHR job applications, newest filters first.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    jobId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only applications for this job',
    },
    applicationStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated groups: ALL, ALL_ACTIVE, NEW, ACTIVE, INACTIVE, HIRED',
    },
    searchString: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Search text',
    },
    newSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only applications after this UTC time, as YYYY-MM-DD HH:MM:SS',
    },
    sortBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'first_name, job_title, rating, phone, status, last_updated, or created_date',
    },
    sortOrder: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ASC or DESC',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, '/api/v1/applicant_tracking/applications', {
        jobId: params.jobId ? bambooHRId(params.jobId, 'Job ID') : undefined,
        applicationStatus: params.applicationStatus?.trim(),
        searchString: params.searchString?.trim(),
        newSince: params.newSince?.trim(),
        sortBy: params.sortBy?.trim(),
        sortOrder: params.sortOrder?.trim(),
        page: params.page,
      }),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response, params) => {
    const { applications, nextPageUrl } = toRecord(await response.json())
    return {
      success: true,
      output: {
        applications: toArray(applications).map(mapBambooHRApplication),
        nextPage: nextPageUrl ? (params?.page ?? 1) + 1 : null,
      },
    }
  },

  outputs: {
    applications: {
      type: 'array',
      description: 'Applications on this page',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Application ID', nullable: true },
          appliedDate: { type: 'string', description: 'When they applied', nullable: true },
          statusId: { type: 'string', description: 'Status ID', nullable: true },
          status: { type: 'string', description: 'Status', nullable: true },
          rating: { type: 'number', description: 'Rating', nullable: true },
          jobId: { type: 'string', description: 'Job ID', nullable: true },
          jobTitle: { type: 'string', description: 'Job title', nullable: true },
          applicantId: { type: 'string', description: 'Applicant ID', nullable: true },
          firstName: { type: 'string', description: 'First name', nullable: true },
          lastName: { type: 'string', description: 'Last name', nullable: true },
          email: { type: 'string', description: 'Email', nullable: true },
          source: { type: 'string', description: 'Where they applied from', nullable: true },
        },
      },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next; null on the last page',
      nullable: true,
    },
  },
}
