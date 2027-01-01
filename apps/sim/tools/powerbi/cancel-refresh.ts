import type { PowerBICancelRefreshResponse, PowerBIRefreshParams } from '@/tools/powerbi/types'
import {
  discardPowerBIBody,
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  POWERBI_REFRESH_ID_PARAM,
  powerBIHeaders,
  powerBIUrl,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiCancelRefreshTool: ToolConfig<
  PowerBIRefreshParams,
  PowerBICancelRefreshResponse
> = {
  id: 'powerbi_cancel_refresh',
  name: 'Power BI Cancel Refresh',
  description:
    'Cancel an in-progress enhanced refresh of a semantic model. Refreshes started from the Power BI portal or a schedule cannot be cancelled this way.',
  version: '1.0.0',
  effect: 'write',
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
    method: 'DELETE',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: (response) => discardPowerBIBody(response, { cancelled: true }),
  outputs: {
    cancelled: { type: 'boolean', description: 'Whether Power BI accepted the cancellation' },
  },
}
