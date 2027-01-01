import { ErrorExtractorId } from '@/tools/error-extractors'
import type { LookerGetDashboardParams, LookerGetDashboardResponse } from '@/tools/looker/types'
import {
  LOOKER_DASHBOARD_DETAIL_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerDashboardDetail,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/Dashboard/dashboard */
export const lookerGetDashboardTool: ToolConfig<
  LookerGetDashboardParams,
  LookerGetDashboardResponse
> = {
  id: 'looker_get_dashboard',
  name: 'Looker Get Dashboard',
  description: 'Read a dashboard with its tiles, the Look or query each tile runs, and its filters',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    dashboardId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Dashboard ID: a number, or model::dashboard_name for a LookML dashboard',
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/dashboards/${lookerSegment(params.dashboardId, 'Dashboard ID')}`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { dashboard: mapLookerDashboardDetail(await readLookerRecord(response)) },
  }),
  outputs: {
    dashboard: {
      type: 'object',
      description: 'The dashboard',
      properties: LOOKER_DASHBOARD_DETAIL_PROPERTIES,
    },
  },
}
