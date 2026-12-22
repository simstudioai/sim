import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TASK_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_TASK_PARAMS, FRESHSERVICE_WORKSPACE_PARAM } from '@/tools/freshservice/params'
import type {
  FreshserviceTaskResponse,
  FreshserviceUpdateTaskParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceTaskPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateTaskTool: ToolConfig<
  FreshserviceUpdateTaskParams,
  FreshserviceTaskResponse
> = {
  id: 'freshservice_update_task',
  name: 'Freshservice Update Task',
  description: 'Change a task on a ticket, problem, change or release.',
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
    taskId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Task ID',
    },
    ...FRESHSERVICE_TASK_PARAMS,
    workspaceId: {
      ...FRESHSERVICE_WORKSPACE_PARAM,
      description: 'Workspace ID to move the task to; the task stays in its workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceTaskPath(params)}/${freshserviceId(params.taskId, 'taskId')}`
      ),
    method: 'PUT',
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
