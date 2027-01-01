import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesDeletedResponse, FreshsalesTaskIdParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteTaskTool: ToolConfig<
  FreshsalesTaskIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_task',
  name: 'Freshsales Delete Task',
  description: 'Delete a task.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    taskId: recordIdParam('ID of the task to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/tasks/${freshsalesId(params.taskId, 'taskId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.taskId, 'taskId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the task' },
    id: { type: 'string', description: 'ID of the deleted task' },
  },
}
