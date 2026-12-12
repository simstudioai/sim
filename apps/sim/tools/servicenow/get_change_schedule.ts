import {
  changeWorkerOutputs,
  transformChangeWorkerResponse,
} from '@/tools/servicenow/get_change_worker'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowChangeSysIdParams,
  ServiceNowChangeWorkerResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getChangeScheduleTool: ToolConfig<
  ServiceNowChangeSysIdParams,
  ServiceNowChangeWorkerResponse
> = {
  id: 'servicenow_get_change_schedule',
  name: 'Get ServiceNow Change Schedule',
  description:
    'Start a search for the time slots in which a ServiceNow change request can be implemented, via the Change Management API. The change request needs a configuration item and planned start and end dates, and the caller needs the sn_change_writer role. The search runs in a background worker: this returns the worker, and Get ServiceNow Change Worker returns the available slots once it completes.',
  version: '1.0.0',
  // tool-effect: the GET starts a background scheduling job that keeps running on the instance
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    changeSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'sys_id of the change request to find time slots for. Use Get ServiceNow Change Request to resolve a CHG number to its sys_id.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      if (!changeSysId) {
        throw new Error('A change request sys_id is required')
      }
      return `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/schedule`
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: transformChangeWorkerResponse,

  outputs: changeWorkerOutputs,
}
