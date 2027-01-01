import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauCancelJobResponse, TableauJobParams } from '@/tools/tableau/types'
import {
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_WRITE,
  tableauHeaders,
  tableauId,
  tableauSiteUrl,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauCancelJobTool: ToolConfig<TableauJobParams, TableauCancelJobResponse> = {
  id: 'tableau_cancel_job',
  name: 'Tableau Cancel Job',
  description:
    'Cancel a queued or running Tableau job, such as an extract refresh, subscription, or flow run. Needs a site or server administrator',
  version: '1.0.0',
  effect: 'write',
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
    ...TABLEAU_WRITE,
    headers: tableauHeaders,
    method: 'PUT',
    url: (params) => tableauSiteUrl(params, `/jobs/${tableauId(params.jobId, 'Job ID')}`),
  },
  transformResponse: async (response, params) => {
    await response.body?.cancel()
    return { success: true, output: { jobId: params?.jobId?.trim() ?? '' } }
  },
  outputs: {
    jobId: { type: 'string', description: 'ID of the canceled job' },
  },
}
