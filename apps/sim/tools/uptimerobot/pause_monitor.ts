import { UPTIMEROBOT_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  mapMonitor,
  MONITOR_OUTPUT_PROPERTIES,
  UPTIMEROBOT_API_BASE,
  uptimeRobotError,
  type UptimeRobotGetMonitorParams,
  uptimeRobotHeaders,
  type UptimeRobotMonitorResponse,
} from '@/tools/uptimerobot/types'

export const uptimeRobotPauseMonitorTool: ToolConfig<
  UptimeRobotGetMonitorParams,
  UptimeRobotMonitorResponse
> = {
  id: 'uptimerobot_pause_monitor',
  name: 'UptimeRobot Pause Monitor',
  description: 'Pause an UptimeRobot monitor so it stops running checks',
  version: '1.0.0',
  effect: 'write',
  oauth: UPTIMEROBOT_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'UptimeRobot API key',
    },
    monitorId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the monitor to pause',
    },
  },

  request: {
    url: (params) => `${UPTIMEROBOT_API_BASE}/monitors/${params.monitorId}/pause`,
    method: 'POST',
    headers: (params) => ({
      ...uptimeRobotHeaders(params.apiKey),
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      throw new Error(await uptimeRobotError(response))
    }
    const data = await response.json()
    return {
      success: true,
      output: { monitor: mapMonitor(data) },
    }
  },

  outputs: {
    monitor: {
      type: 'object',
      description: 'The paused monitor',
      properties: MONITOR_OUTPUT_PROPERTIES,
    },
  },
}
