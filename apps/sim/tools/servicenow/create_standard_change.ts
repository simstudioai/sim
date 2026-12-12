import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeRecordWriteResponse,
  ServiceNowCreateStandardChangeParams,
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

export const createStandardChangeTool: ToolConfig<
  ServiceNowCreateStandardChangeParams,
  ServiceNowChangeRecordWriteResponse
> = {
  id: 'servicenow_create_standard_change',
  name: 'Create ServiceNow Standard Change',
  description:
    'Create a standard change request from a pre-approved standard change template, via the Change Management API. The template fills the change; pass fields only to override values the template allows. Description, backout plan, test plan, implementation plan, read-only fields, and fields not on the template are ignored and reported back in ignoredFields.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    templateSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the standard change template (std_change_record_producer). Use List ServiceNow Standard Change Templates to find it.',
    },
    values: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Template field values to set on the new change, as a JSON object of raw column names (e.g., {"short_description": "Add network switch to cabinet", "assignment_group": "<group sys_id>"}).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const templateSysId = params.templateSysId?.trim()
      if (!templateSysId) {
        throw new Error('A standard change template sys_id is required')
      }
      return `${baseUrl}/api/sn_chg_rest/change/standard/${safeUrlPathSegment(templateSysId, 'templateSysId')}`
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      return parseJsonObjectParam(params.values, 'values') ?? {}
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
    sysId: {
      type: 'string',
      description: 'Sys_id of the new standard change request',
      nullable: true,
    },
    record: {
      type: 'json',
      description:
        'The created change request. Its columns depend on the instance; every field is an object of the form {value, display_value}',
      nullable: true,
    },
    ignoredFields: {
      type: 'array',
      description:
        "Names of the passed fields ServiceNow did not apply because they are read-only or not on the template (from the response's __meta.ignoredFields)",
      items: { type: 'string', description: 'Field name' },
    },
  },
}
