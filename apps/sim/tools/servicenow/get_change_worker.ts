import { toNumberOrNull } from '@sim/utils/coerce'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowGetChangeWorkerParams,
  ServiceNowGetChangeWorkerResponse,
  ServiceNowRecord,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecord,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Reads the worker record the Change Management API answers with for a background job. */
export function readChangeWorker(result: ServiceNowRecord) {
  const worker = readRecord(result, 'worker')
  const state = readRecord(result, 'state')
  return {
    workerSysId: worker ? readString(worker, 'sysId') : null,
    workerLink: worker ? readString(worker, 'link') : null,
    stateValue: state ? toNumberOrNull(state.value) : null,
    stateLabel: state ? readString(state, 'display_value') : null,
    type: readString(result, 'type'),
    request: readString(result, 'request'),
    messages: readRecord(result, 'messages'),
  }
}

/** Transform for the endpoints that only start a background job. */
export async function transformChangeWorkerResponse(response: Response) {
  const data = await parseServiceNowResponse(response)
  return { success: true as const, output: readChangeWorker(toRecordObject(data.result)) }
}

export const changeWorkerOutputs = {
  workerSysId: {
    type: 'string',
    description: 'Sys_id of the asynchronous worker, for Get ServiceNow Change Worker',
    nullable: true,
  },
  workerLink: {
    type: 'string',
    description: 'REST URL that returns the worker status',
    nullable: true,
  },
  stateValue: {
    type: 'number',
    description: 'Numeric worker state: 1 to 4, matching stateLabel',
    nullable: true,
  },
  stateLabel: {
    type: 'string',
    description: 'Worker state: Waiting, In-Progress, Complete, or Error',
    nullable: true,
  },
  type: {
    type: 'string',
    description: 'Type of work, e.g. affected, impacted, offering, or schedule',
    nullable: true,
  },
  request: {
    type: 'string',
    description: 'The original request the worker is processing, as a JSON string',
    nullable: true,
  },
  messages: {
    type: 'json',
    description: 'Worker messages as {errorMessages, warningMessages, infoMessages}, each an array',
    nullable: true,
  },
} satisfies ToolConfig['outputs']

export const getChangeWorkerTool: ToolConfig<
  ServiceNowGetChangeWorkerParams,
  ServiceNowGetChangeWorkerResponse
> = {
  id: 'servicenow_get_change_worker',
  name: 'Get ServiceNow Change Worker',
  description:
    'Read the status, messages, and results of a ServiceNow Change Management asynchronous worker, such as the one Add CIs to ServiceNow Change or Get ServiceNow Change Schedule starts. For a schedule worker, payload.spans lists the available time slots once the state is Complete.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    workerSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the worker (chg_mgt_worker), from the workerSysId output of the operation that started it.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const workerSysId = params.workerSysId?.trim()
      if (!workerSysId) {
        throw new Error('A worker sys_id is required')
      }
      return `${baseUrl}/api/sn_chg_rest/change/worker/${safeUrlPathSegment(workerSysId, 'workerSysId')}`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)
    return {
      success: true,
      output: { ...readChangeWorker(result), payload: readRecord(result, 'payload') },
    }
  },

  outputs: {
    ...changeWorkerOutputs,
    payload: {
      type: 'json',
      description:
        'Results of a schedule worker: {spans: [{start, end}]}, where start and end are {value, display_value} date-times of an available time slot. Absent for other workers and when no slot is available',
      nullable: true,
    },
  },
}
