import { toRecord } from '@sim/utils/object'
import { FRESHSALES_TASK_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_TASK_PARAMS, freshsalesTaskBody } from '@/tools/freshsales/params'
import type { FreshsalesCreateTaskParams, FreshsalesTaskResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateTaskTool: ToolConfig<
  FreshsalesCreateTaskParams,
  FreshsalesTaskResponse
> = {
  id: 'freshsales_create_task',
  name: 'Freshsales Create Task',
  description: 'Create a task on a contact, account or deal and assign it to a user.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_TASK_PARAMS, [
      'title',
      'dueDate',
      'ownerId',
      'targetableType',
      'targetableId',
    ]),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/tasks'),
    method: 'POST',
    body: (params) => ({ task: freshsalesTaskBody(params) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { task: mapFreshworksFields(data.task, FRESHSALES_TASK_PROPERTIES) },
    }
  },
  outputs: {
    task: { type: 'object', description: 'The new task', properties: FRESHSALES_TASK_PROPERTIES },
  },
}
