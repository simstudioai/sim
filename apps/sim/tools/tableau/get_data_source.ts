import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { TableauDataSourceParams, TableauGetDataSourceResponse } from '@/tools/tableau/types'
import {
  DATA_SOURCE_PROPERTIES,
  mapDataSource,
  readTableauJson,
  TABLEAU_AUTH_PARAMS,
  TABLEAU_OAUTH,
  TABLEAU_READ,
  tableauId,
  tableauSiteUrl,
} from '@/tools/tableau/utils'
import type { ToolConfig } from '@/tools/types'

export const tableauGetDataSourceTool: ToolConfig<
  TableauDataSourceParams,
  TableauGetDataSourceResponse
> = {
  id: 'tableau_get_data_source',
  name: 'Tableau Get Data Source',
  description:
    'Get a Tableau published data source with its project, owner, certification, and tags',
  version: '1.0.0',
  effect: 'read',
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
    ...TABLEAU_READ,
    url: (params) =>
      tableauSiteUrl(params, `/datasources/${tableauId(params.dataSourceId, 'Data source ID')}`),
  },
  transformResponse: async (response) => {
    const dataSource = toRecord((await readTableauJson(response)).datasource)
    return { success: true, output: { dataSource: mapDataSource(dataSource) } }
  },
  outputs: {
    dataSource: {
      type: 'object',
      description: 'The data source',
      properties: DATA_SOURCE_PROPERTIES,
    },
  },
}
