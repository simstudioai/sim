import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TASK_PROPERTIES } from '@/tools/freshservice/outputs'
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
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Task title',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Task description',
    },
    status: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 open, 2 in progress, 3 completed',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When it is due (ISO 8601)',
    },
    notifyBefore: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Seconds before the due date to send a reminder',
    },
    agentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent to assign',
    },
    groupId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the group to assign',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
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
