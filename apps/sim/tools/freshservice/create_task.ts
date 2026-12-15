import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TASK_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_TASK_PARAMS,
  FRESHSERVICE_WORKSPACE_PARAM,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
import type {
  FreshserviceCreateTaskParams,
  FreshserviceTaskResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceNumber,
  freshserviceTaskPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateTaskTool: ToolConfig<
  FreshserviceCreateTaskParams,
  FreshserviceTaskResponse
> = {
  id: 'freshservice_create_task',
  name: 'Freshservice Create Task',
  description: 'Add a task to a ticket, problem, change or release.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Record type: ticket (default), problem, change or release',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the record, such as 12 or INC-12',
    },
    ...requireFreshserviceParams(FRESHSERVICE_TASK_PARAMS, ['title']),
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, freshserviceTaskPath(params)),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        title: params.title,
        description: params.description,
        status: freshserviceNumber(params.status, 'status'),
        due_date: params.dueDate,
        notify_before: freshserviceNumber(params.notifyBefore, 'notifyBefore'),
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { task: mapFreshservice(data.task, FRESHSERVICE_TASK_PROPERTIES) },
    }
  },
  outputs: {
    task: { type: 'object', description: 'The task', properties: FRESHSERVICE_TASK_PROPERTIES },
  },
}
