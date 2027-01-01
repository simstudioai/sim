import {
  POWERBI_PARAMETER_OUTPUT_PROPERTIES,
  type PowerBIDatasetParams,
  type PowerBIGetParametersResponse,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBICollection,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIParameter,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiGetParametersTool: ToolConfig<
  PowerBIDatasetParams,
  PowerBIGetParametersResponse
> = {
  id: 'powerbi_get_parameters',
  name: 'Power BI Get Parameters',
  description:
    'List the Power Query parameters of a semantic model with their types and current values. Models with SQL, Oracle, Teradata, or SAP HANA DirectQuery connections, and models changed through the XMLA endpoint, are not supported.',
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
      powerBIUrl(['groups', params.groupId, 'datasets', params.datasetId, 'parameters']),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => {
    const parameters = powerBICollection(await readPowerBIJson(response, context?.signal)).map(
      projectPowerBIParameter
    )
    return { success: true, output: { parameters, parameterCount: parameters.length } }
  },
  outputs: {
    parameters: {
      type: 'array',
      description: 'Semantic model parameters',
      items: { type: 'object', properties: POWERBI_PARAMETER_OUTPUT_PROPERTIES },
    },
    parameterCount: { type: 'number', description: 'Number of parameters returned' },
  },
}
