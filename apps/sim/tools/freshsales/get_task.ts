import { toRecord } from '@sim/utils/object'
import { FRESHSALES_TASK_PROPERTIES } from '@/tools/freshsales/outputs'
import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesTaskIdParams, FreshsalesTaskResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_READ,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesGetTaskTool: ToolConfig<FreshsalesTaskIdParams, FreshsalesTaskResponse> = {
  id: 'freshsales_get_task',
  name: 'Freshsales Get Task',
  description: 'Get a task by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    taskId: recordIdParam('Task ID'),
  },
  request: {
    ...FRESHSALES_READ,
    url: (params) =>
      freshsalesUrl(params.domain, `/tasks/${freshsalesId(params.taskId, 'taskId')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { task: mapFreshworksFields(data.task, FRESHSALES_TASK_PROPERTIES) },
    }
  },
  outputs: {
    task: { type: 'object', description: 'The task', properties: FRESHSALES_TASK_PROPERTIES },
  },
}
