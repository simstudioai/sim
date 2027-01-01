import type { TableauListJobsParams, TableauListJobsResponse } from '@/tools/tableau/types'
import {
  BACKGROUND_JOB_PROPERTIES,
  mapBackgroundJob,
  TABLEAU_PAGE_PARAMS,
  tableauListTool,
  tableauPageQuery,
  tableauSiteUrl,
} from '@/tools/tableau/utils'

export const tableauListJobsTool = tableauListTool<TableauListJobsParams, TableauListJobsResponse>({
  id: 'tableau_list_jobs',
  name: 'Tableau List Jobs',
  description:
    'List background jobs on the Tableau site, such as extract refreshes and flow runs, one page at a time. Needs a site or server administrator',
  params: {
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter expression as field:operator:value, joined with commas, e.g. jobType:eq:refresh_extracts, progress:lte:0, or createdAt:gt:2026-01-01T00:00:00Z',
    },
    ...TABLEAU_PAGE_PARAMS,
  },
  url: (params) =>
    tableauSiteUrl(params, '/jobs', {
      ...tableauPageQuery(params),
      filter: params.filter?.trim() || undefined,
    }),
  results: {
    output: 'jobs',
    collection: 'backgroundJobs',
    item: 'backgroundJob',
    map: mapBackgroundJob,
    description: 'Jobs on this page',
    properties: BACKGROUND_JOB_PROPERTIES,
  },
})
