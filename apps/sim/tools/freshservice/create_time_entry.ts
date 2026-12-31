import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TIME_ENTRY_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_TIME_ENTRY_PARAMS,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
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
  freshserviceTimeSpent,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateTimeEntryTool: ToolConfig<
  FreshserviceCreateTimeEntryParams,
  FreshserviceTimeEntryResponse
> = {
  id: 'freshservice_create_time_entry',
  name: 'Freshservice Create Time Entry',
  description: 'Log time an agent spent on a ticket.',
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
    ...requireFreshserviceParams(FRESHSERVICE_TIME_ENTRY_PARAMS, ['timeSpent']),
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
        time_spent: freshserviceTimeSpent(params.timeSpent),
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
      description: 'The time entry',
      properties: FRESHSERVICE_TIME_ENTRY_PROPERTIES,
    },
  },
}
