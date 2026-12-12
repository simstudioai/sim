import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeSysIdParams,
  ServiceNowCheckChangeConflictsResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const checkChangeConflictsTool: ToolConfig<
  ServiceNowChangeSysIdParams,
  ServiceNowCheckChangeConflictsResponse
> = {
  id: 'servicenow_check_change_conflicts',
  name: 'Check ServiceNow Change Conflicts',
  description:
    'Start conflict checking for a ServiceNow change request, via the Change Management API. The check runs in the background; read its status and results with Get ServiceNow Change Conflicts.',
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
        'sys_id of the change request to check. Use Get ServiceNow Change Request to resolve a CHG number to its sys_id.',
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
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)

    return {
      success: true,
      output: {
        conflictCheckSysId: typeof data.result === 'string' ? data.result : null,
      },
    }
  },

  outputs: {
    conflictCheckSysId: {
      type: 'string',
      description: 'Sys_id of the conflict checking process that was started',
      nullable: true,
    },
  },
}
