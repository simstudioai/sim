import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeRecordWriteResponse,
  ServiceNowCreateChangeTaskParams,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseJsonObjectParam,
  parseServiceNowResponse,
  readRecord,
  readString,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const createChangeTaskTool: ToolConfig<
  ServiceNowCreateChangeTaskParams,
  ServiceNowChangeRecordWriteResponse
> = {
  id: 'servicenow_create_change_task',
  name: 'Create ServiceNow Change Task',
  description:
    'Create a change task on a ServiceNow change request, via the Change Management API, starting from the default change task record. Read-only fields and fields that do not exist are ignored and reported back in ignoredFields.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    changeSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the change request the task belongs to. Use Get ServiceNow Change Request to resolve a CHG number to its sys_id.',
    },
    values: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Field values for the new task, as a JSON object of raw column names (e.g., {"short_description": "Retire node", "assignment_group": "<group sys_id>"}).',
    },
  },

  request: {
    /**
     * The Change Management API documents this endpoint's field values as URL
     * query parameters, unlike the update endpoint, which takes a JSON body.
     */
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      if (!changeSysId) {
        throw new Error('A change request sys_id is required')
      }

      const fields = parseJsonObjectParam(params.values, 'values') ?? {}

      const searchParams = new URLSearchParams()
      for (const [name, value] of Object.entries(fields)) {
        if (value === undefined || value === null) continue
        searchParams.append(name, typeof value === 'object' ? JSON.stringify(value) : String(value))
      }

      return withQueryString(
        `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/task`,
        searchParams
      )
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const record = toRecordArray(data.result)[0] ?? null
    const sysIdField = record ? readRecord(record, 'sys_id') : null
    const meta = record ? readRecord(record, '__meta') : null
    /** The documented sample for this endpoint spells the key flat, as `__meta.ignoredFields`. */
    const rawIgnored = meta?.ignoredFields ?? record?.['__meta.ignoredFields']
    const ignoredFields = Array.isArray(rawIgnored) ? rawIgnored.map(String) : []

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
    sysId: { type: 'string', description: 'Sys_id of the new change task', nullable: true },
    record: {
      type: 'json',
      description:
        'The created change task. Its columns depend on the instance; every field is an object of the form {value, display_value}, and parent holds the owning change request',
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
