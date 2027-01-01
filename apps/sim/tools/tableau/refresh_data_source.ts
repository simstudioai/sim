import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauDataSourceParams, TableauRefreshResponse } from '@/tools/tableau/types'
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

export const tableauRefreshDataSourceTool: ToolConfig<
  TableauDataSourceParams,
  TableauRefreshResponse
> = {
  id: 'tableau_refresh_data_source',
  name: 'Tableau Refresh Data Source',
  description:
    'Start a full extract refresh of a Tableau published data source now. Returns the job to track with Get Job',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
  oauth: TABLEAU_OAUTH,
  params: {
    ...TABLEAU_AUTH_PARAMS,
    dataSourceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Data source ID, from List Data Sources',
    },
  },
  request: {
    ...TABLEAU_WRITE,
    method: 'POST',
    url: (params) =>
      tableauSiteUrl(
        params,
        `/datasources/${tableauId(params.dataSourceId, 'Data source ID')}/refresh`
      ),
    body: () => ({ extractRefresh: {} }),
  },
  transformResponse: async (response) => {
    const job = toRecord((await readTableauJson(response)).job)
    const target = refreshTarget(job, 'datasource')
    return {
      success: true,
      output: { job: mapJob(job), targetId: target.id, targetName: target.name },
    }
  },
  outputs: {
    job: { type: 'object', description: 'The refresh job', properties: JOB_PROPERTIES },
    targetId: {
      type: 'string',
      description: 'ID of the refreshed published data source',
      nullable: true,
    },
    targetName: {
      type: 'string',
      description: 'Name of the refreshed published data source',
      nullable: true,
    },
  },
}
