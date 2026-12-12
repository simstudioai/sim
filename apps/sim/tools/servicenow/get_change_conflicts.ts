import { toNumberOrNull } from '@sim/utils/coerce'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeSysIdParams,
  ServiceNowGetChangeConflictsResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readRecordArray,
  readString,
  toRecordObject,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getChangeConflictsTool: ToolConfig<
  ServiceNowChangeSysIdParams,
  ServiceNowGetChangeConflictsResponse
> = {
  id: 'servicenow_get_change_conflicts',
  name: 'Get ServiceNow Change Conflicts',
  description:
    'Read the status of the running conflict check for a ServiceNow change request, or the results of the last completed one, via the Change Management API. Start a check with Check ServiceNow Change Conflicts.',
  version: '1.0.0',
  effect: 'read',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    changeSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the change request whose conflict check to read.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      if (!changeSysId) {
        throw new Error('A change request sys_id is required')
      }
      return `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/conflict`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const result = toRecordObject(data.result)

    return {
      success: true,
      output: {
        checkStatus: readString(result, 'status'),
        jobStatus: readString(result, 'job_status'),
        lastRun: readString(result, 'last_run'),
        recordCount: toNumberOrNull(result.record_count),
        conflicts: readRecordArray(result, 'conflicts'),
      },
    }
  },

  outputs: {
    checkStatus: {
      type: 'string',
      description:
        'Outcome of the conflict check, such as "Conflict" or "Not run". ServiceNow reports "Conflict" even when none were found, so read conflicts to decide',
      nullable: true,
    },
    jobStatus: {
      type: 'string',
      description: 'Status of the conflict checking job',
      nullable: true,
    },
    lastRun: {
      type: 'string',
      description: 'Date and time the last conflict check started',
      nullable: true,
    },
    recordCount: { type: 'number', description: 'Number of records checked', nullable: true },
    conflicts: {
      type: 'array',
      description:
        'Conflicts found; empty when there are none. Columns depend on the instance; every field is an object of the form {value, display_value}, e.g. change (the conflicting change request) and type (e.g. not_in_maintenance_window)',
    },
  },
}
