import {
  POWERBI_DATASOURCE_OUTPUT_PROPERTIES,
  type PowerBIDatasetParams,
  type PowerBIGetDatasourcesResponse,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBICollection,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIDatasource,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiGetDatasourcesTool: ToolConfig<
  PowerBIDatasetParams,
  PowerBIGetDatasourcesResponse
> = {
  id: 'powerbi_get_datasources',
  name: 'Power BI Get Data Sources',
  description:
    'List the data sources of a semantic model with their type, connection details, and bound gateway. Requires Write permission on the model.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    datasetId: POWERBI_DATASET_ID_PARAM,
  },
  request: {
    url: (params) =>
      powerBIUrl(['groups', params.groupId, 'datasets', params.datasetId, 'datasources']),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => {
    const datasources = powerBICollection(await readPowerBIJson(response, context?.signal)).map(
      projectPowerBIDatasource
    )
    return { success: true, output: { datasources, datasourceCount: datasources.length } }
  },
  outputs: {
    datasources: {
      type: 'array',
      description: 'Semantic model data sources',
      items: { type: 'object', properties: POWERBI_DATASOURCE_OUTPUT_PROPERTIES },
    },
    datasourceCount: { type: 'number', description: 'Number of data sources returned' },
  },
}
