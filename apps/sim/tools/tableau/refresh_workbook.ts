import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauRefreshResponse, TableauWorkbookParams } from '@/tools/tableau/types'
import {
  JOB_PROPERTIES,
  mapJob,
  readTableauJson,
  refreshTarget,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_WRITE,
  tableauId,
  tableauSiteUrl,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauRefreshWorkbookTool: ToolConfig<TableauWorkbookParams, TableauRefreshResponse> =
  {
    id: 'tableau_refresh_workbook',
    name: 'Tableau Refresh Workbook',
    description:
      'Start a full extract refresh of a Tableau workbook now. Returns the job to track with Get Job',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
    oauth: TABLEAU_OAUTH,
    params: {
      ...TABLEAU_AUTH_PARAMS,
      workbookId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Workbook ID, from List Workbooks',
      },
    },
    request: {
      ...TABLEAU_WRITE,
      method: 'POST',
      url: (params) =>
        tableauSiteUrl(params, `/workbooks/${tableauId(params.workbookId, 'Workbook ID')}/refresh`),
      body: () => ({ extractRefresh: {} }),
    },
    transformResponse: async (response) => {
      const job = toRecord((await readTableauJson(response)).job)
      const target = refreshTarget(job, 'workbook')
      return {
        success: true,
        output: { job: mapJob(job), targetId: target.id, targetName: target.name },
      }
    },
    outputs: {
      job: { type: 'object', description: 'The refresh job', properties: JOB_PROPERTIES },
      targetId: { type: 'string', description: 'ID of the refreshed workbook', nullable: true },
      targetName: { type: 'string', description: 'Name of the refreshed workbook', nullable: true },
    },
  }
