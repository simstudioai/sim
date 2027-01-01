import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_TIME_ENTRY_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceCreateTimeEntryParams,
  FreshserviceTimeEntryResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceTimerTimeSpent,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import { freshworksNumericId } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateTimeEntryTool: ToolConfig<
  FreshserviceCreateTimeEntryParams,
  FreshserviceTimeEntryResponse
> = {
  id: 'freshservice_create_time_entry',
  name: 'Freshservice Create Time Entry',
  description: 'Log time an agent spent on a ticket, or start a timer for it.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID, such as 12 or INC-12',
    },
    ...FRESHSERVICE_TIME_ENTRY_PARAMS,
    billable: {
      ...FRESHSERVICE_TIME_ENTRY_PARAMS.billable,
      description: 'Whether the time is billable (default true)',
    },
    executedAt: {
      ...FRESHSERVICE_TIME_ENTRY_PARAMS.executedAt,
      description: 'When the work was done, in ISO 8601, no later than now (default now)',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/time_entries`
      ),
    method: 'POST',
    body: (params) => ({
      time_entry: freshserviceBody({
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        timer_running: params.timerRunning,
        time_spent: freshserviceTimerTimeSpent(params.timeSpent, params.timerRunning, true),
        note: params.note,
        billable: params.billable,
        executed_at: params.executedAt,
        task_id: params.taskId
          ? freshworksNumericId(freshserviceId(params.taskId, 'taskId'), 'taskId')
          : undefined,
      }),
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { timeEntry: mapFreshservice(data.time_entry, FRESHSERVICE_TIME_ENTRY_PROPERTIES) },
    }
  },
  outputs: {
    timeEntry: {
      type: 'object',
      description: 'The time entry',
      properties: FRESHSERVICE_TIME_ENTRY_PROPERTIES,
    },
  },
}
