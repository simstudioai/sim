import type {
  FreshserviceDeleteTaskParams,
  FreshserviceTaskIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceTaskPath,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceDeleteTaskTool: ToolConfig<
  FreshserviceDeleteTaskParams,
  FreshserviceTaskIdResponse
> = {
  id: 'freshservice_delete_task',
  name: 'Freshservice Delete Task',
  description:
    'Permanently delete a task from a ticket, problem, change or release. It cannot be restored.',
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
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceTaskPath(params)}/${freshserviceId(params.taskId, 'taskId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { taskId: parseFreshserviceId(params?.taskId) ?? '' },
  }),
  outputs: {
    taskId: { type: 'string', description: 'ID of the deleted task' },
  },
}
