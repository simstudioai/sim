import {
  POWERBI_REFRESH_SCHEDULE_OUTPUT_PROPERTIES,
  type PowerBIDatasetParams,
  type PowerBIGetRefreshScheduleResponse,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBIHeaders,
  powerBIUrl,
  projectPowerBIRefreshSchedule,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiGetRefreshScheduleTool: ToolConfig<
  PowerBIDatasetParams,
  PowerBIGetRefreshScheduleResponse
> = {
  id: 'powerbi_get_refresh_schedule',
  name: 'Power BI Get Refresh Schedule',
  description:
    'Get the scheduled refresh settings of an Import-mode semantic model: days, times, time zone, whether it is enabled, and the failure notification.',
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
      powerBIUrl(['groups', params.groupId, 'datasets', params.datasetId, 'refreshSchedule']),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => ({
    success: true,
    output: {
      schedule: projectPowerBIRefreshSchedule(await readPowerBIJson(response, context?.signal)),
    },
  }),
  outputs: {
    schedule: {
      type: 'object',
      description: 'Scheduled refresh settings',
      properties: POWERBI_REFRESH_SCHEDULE_OUTPUT_PROPERTIES,
    },
  },
}
