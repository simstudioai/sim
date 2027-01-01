import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_TIME_ENTRY_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceTimeEntryResponse,
  FreshserviceUpdateTimeEntryParams,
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

export const freshserviceUpdateTimeEntryTool: ToolConfig<
  FreshserviceUpdateTimeEntryParams,
  FreshserviceTimeEntryResponse
> = {
  id: 'freshservice_update_time_entry',
  name: 'Freshservice Update Time Entry',
  description:
    'Change a time entry on a ticket. Freshservice needs the agent the time belongs to on every update; a running timer must be stopped before its time spent can change.',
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
    timeEntryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Time entry ID, from List Time Entries',
    },
    ...FRESHSERVICE_TIME_ENTRY_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/time_entries/${freshserviceId(params.timeEntryId, 'timeEntryId')}`
      ),
    method: 'PUT',
    body: (params) => ({
      time_entry: freshserviceBody({
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        timer_running: params.timerRunning,
        time_spent: freshserviceTimerTimeSpent(params.timeSpent, params.timerRunning, false),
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
      description: 'The updated time entry',
      properties: FRESHSERVICE_TIME_ENTRY_PROPERTIES,
    },
  },
}
