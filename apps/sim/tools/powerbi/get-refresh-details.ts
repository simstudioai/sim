import {
  POWERBI_REFRESH_DETAILS_OUTPUT_PROPERTIES,
  type PowerBIGetRefreshDetailsResponse,
  type PowerBIRefreshParams,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  POWERBI_REFRESH_ID_PARAM,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIRefreshDetails,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiGetRefreshDetailsTool: ToolConfig<
  PowerBIRefreshParams,
  PowerBIGetRefreshDetailsResponse
> = {
  id: 'powerbi_get_refresh_details',
  name: 'Power BI Get Refresh Details',
  description:
    'Get the status and execution details of one semantic model refresh by its request ID, including attempts and, for an enhanced refresh, per-table status and engine messages. Returns inProgress while the refresh is still running.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    datasetId: POWERBI_DATASET_ID_PARAM,
    refreshId: POWERBI_REFRESH_ID_PARAM,
  },
  request: {
    url: (params) =>
      powerBIUrl([
        'groups',
        params.groupId,
        'datasets',
        params.datasetId,
        'refreshes',
        params.refreshId,
      ]),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => ({
    success: true,
    output: {
      refreshDetails: projectPowerBIRefreshDetails(
        await readPowerBIJson(response, context?.signal)
      ),
      inProgress: response.status === 202,
    },
  }),
  outputs: {
    refreshDetails: {
      type: 'object',
      description: 'Refresh status and execution details',
      properties: POWERBI_REFRESH_DETAILS_OUTPUT_PROPERTIES,
    },
    inProgress: {
      type: 'boolean',
      description: 'Whether Power BI reported the refresh as still in progress (HTTP 202)',
    },
  },
}
