import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauGetJobResponse, TableauJobParams } from '@/tools/tableau/types'
import {
  JOB_PROPERTIES,
  mapJob,
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  tableauId,
  tableauSiteUrl,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetJobTool: ToolConfig<TableauJobParams, TableauGetJobResponse> = {
  id: 'tableau_get_job',
  name: 'Tableau Get Job',
  description:
    'Get the status of a Tableau job, such as an extract refresh: progress, finish code, and status notes. Needs a site or server administrator',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    jobId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Job ID, from a refresh or from List Jobs',
    },
  },
  request: {
    ...TABLEAU_READ,
    url: (params) => tableauSiteUrl(params, `/jobs/${tableauId(params.jobId, 'Job ID')}`),
  },
  transformResponse: async (response) => {
    const job = toRecord((await readTableauJson(response)).job)
    return { success: true, output: { job: mapJob(job) } }
  },
  outputs: {
    job: { type: 'object', description: 'The job', properties: JOB_PROPERTIES },
  },
}
