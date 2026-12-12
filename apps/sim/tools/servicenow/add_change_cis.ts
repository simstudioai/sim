import {
  changeWorkerOutputs,
  transformChangeWorkerResponse,
} from '@/tools/servicenow/get_change_worker'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowAddChangeCisParams,
  ServiceNowChangeWorkerResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, normalizeInstanceUrl } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const addChangeCisTool: ToolConfig<
  ServiceNowAddChangeCisParams,
  ServiceNowChangeWorkerResponse
> = {
  id: 'servicenow_add_change_cis',
  name: 'Add CIs to ServiceNow Change',
  description:
    'Associate configuration items with a ServiceNow change request as affected CIs, impacted services, or impacted service offerings, via the Change Management API. ServiceNow does the work asynchronously: the response describes the worker, and Get ServiceNow Change Worker reports when it finishes and any errors.',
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
        'sys_id of the change request. Use Get ServiceNow Change Request to resolve a CHG number to its sys_id.',
    },
    associationType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'How the CIs relate to the change: "affected" (CIs affected by the change), "impacted" (services impacted), or "offering" (impacted service offerings).',
    },
    cmdbCiSysIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sys_ids of the CMDB configuration items to associate (e.g., "caf043a3b7fb23000999e4f6ee11a9c0,06f043a3b7fb23000999e4f6ee11a9c1").',
    },
    refreshImpactedServices: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'With associationType "affected", set to true to also populate the impacted services from the affected CIs. Defaults to false.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      if (!changeSysId) {
        throw new Error('A change request sys_id is required')
      }
      return `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/ci`
    },
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const associationType = params.associationType?.trim()
      if (!associationType) {
        throw new Error('An association type is required')
      }
      const ciSysIds = (
        Array.isArray(params.cmdbCiSysIds)
          ? params.cmdbCiSysIds
          : String(params.cmdbCiSysIds ?? '').split(',')
      )
        .map((sysId) => String(sysId).trim())
        .filter(Boolean)
      if (ciSysIds.length === 0) {
        throw new Error('At least one CMDB CI sys_id is required')
      }

      const body: Record<string, unknown> = {
        association_type: associationType,
        cmdb_ci_sys_ids: ciSysIds,
      }
      if (params.refreshImpactedServices !== undefined && params.refreshImpactedServices !== null) {
        body.refresh_impacted_services = params.refreshImpactedServices
      }
      return body
    },
  },

  transformResponse: transformChangeWorkerResponse,

  outputs: changeWorkerOutputs,
}
