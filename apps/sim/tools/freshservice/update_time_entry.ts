import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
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
  freshserviceTimeSpent,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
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
    agentId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID of the agent the time belongs to',
    },
    timeSpent: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Time spent as hours and minutes, such as 01:30',
    },
    note: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'What the time was spent on',
    },
    billable: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the time is billable',
    },
    executedAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When the work was done, in ISO 8601, no later than now',
    },
    taskId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of a task on the ticket assigned to the same agent',
    },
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
        time_spent: params.timeSpent ? freshserviceTimeSpent(params.timeSpent) : undefined,
        note: params.note,
        billable: params.billable,
        executed_at: params.executedAt,
        task_id: params.taskId ? Number(freshserviceId(params.taskId, 'taskId')) : undefined,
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
