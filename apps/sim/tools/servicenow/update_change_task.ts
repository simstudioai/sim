import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeRecordWriteResponse,
  ServiceNowUpdateChangeTaskParams,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readRecord,
  readString,
  toRecordArray,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const updateChangeTaskTool: ToolConfig<
  ServiceNowUpdateChangeTaskParams,
  ServiceNowChangeRecordWriteResponse
> = {
  id: 'servicenow_update_change_task',
  name: 'Update ServiceNow Change Task',
  description:
    'Update a change task on a ServiceNow change request, via the Change Management API. ServiceNow checks that the task belongs to the given change request. Read-only fields and fields that do not exist are ignored and reported back in ignoredFields.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    changeSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the change request the task belongs to.',
    },
    taskSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the change task to update. Use List ServiceNow Change Tasks to find it.',
    },
    values: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Field values to update, as a JSON object of raw column names (e.g., {"state": "assess", "short_description": "Retire both nodes"}).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      const taskSysId = params.taskSysId?.trim()
      if (!changeSysId) throw new Error('A change request sys_id is required')
      if (!taskSysId) throw new Error('A change task sys_id is required')
      return `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/task/${safeUrlPathSegment(taskSysId, 'taskSysId')}`
    },
    method: 'PATCH',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const fields = parseJsonObjectParam(params.values, 'values') ?? {}
      if (Object.keys(fields).length === 0) {
        throw new Error('At least one field to update is required')
      }
      return fields
    },
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const record = toRecordArray(data.result)[0] ?? null
    const sysIdField = record ? readRecord(record, 'sys_id') : null
    const meta = record ? readRecord(record, '__meta') : null
    const ignoredFields =
      meta && Array.isArray(meta.ignoredFields) ? meta.ignoredFields.map(String) : []

    return {
      success: true,
      output: {
        sysId: sysIdField ? readString(sysIdField, 'value') : null,
        record,
        ignoredFields,
      },
    }
  },

  outputs: {
    sysId: { type: 'string', description: 'Sys_id of the updated change task', nullable: true },
    record: {
      type: 'json',
      description:
        'The updated change task. Its columns depend on the instance; every field is an object of the form {value, display_value}, and parent holds the owning change request',
      nullable: true,
    },
    ignoredFields: {
      type: 'array',
      description:
        "Names of the passed fields ServiceNow did not apply because they are read-only or do not exist (from the response's __meta.ignoredFields)",
      items: { type: 'string', description: 'Field name' },
    },
  },
}
