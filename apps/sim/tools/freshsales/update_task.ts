import { toRecord } from '@sim/utils/object'
import { FRESHSALES_TASK_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_TASK_PARAMS,
  freshsalesTaskBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type { FreshsalesTaskResponse, FreshsalesUpdateTaskParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateTaskTool: ToolConfig<
  FreshsalesUpdateTaskParams,
  FreshsalesTaskResponse
> = {
  id: 'freshsales_update_task',
  name: 'Freshsales Update Task',
  description: 'Update a task. Set status to 1 to mark it done.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    taskId: recordIdParam('ID of the task to update'),
    ...FRESHSALES_TASK_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/tasks/${freshsalesId(params.taskId, 'taskId')}`),
    method: 'PUT',
    body: (params) => ({ task: requireChanges(freshsalesTaskBody(params)) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { task: mapFreshworksFields(data.task, FRESHSALES_TASK_PROPERTIES) },
    }
  },
  outputs: {
    task: {
      type: 'object',
      description: 'The updated task',
      properties: FRESHSALES_TASK_PROPERTIES,
    },
  },
}
