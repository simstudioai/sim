import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowListChangeCisParams,
  ServiceNowListChangeCisResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  toRecordArray,
  withQueryString,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listChangeCisTool: ToolConfig<
  ServiceNowListChangeCisParams,
  ServiceNowListChangeCisResponse
> = {
  id: 'servicenow_list_change_cis',
  name: 'List ServiceNow Change CIs',
  description:
    'List the configuration items associated with a ServiceNow change request for one association type (affected CIs, impacted services, or impacted service offerings), via the Change Management API.',
  version: '1.0.0',
  effect: 'read',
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
        'Which associations to list: "affected" (CIs affected by the change), "impacted" (services impacted), or "offering" (impacted service offerings).',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ServiceNow encoded query used to filter the associations.',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of associations to return (sysparm_limit). ServiceNow defaults to 500.',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of associations to skip for pagination (sysparm_offset).',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      const changeSysId = params.changeSysId?.trim()
      if (!changeSysId) {
        throw new Error('A change request sys_id is required')
      }
      const associationType = params.associationType?.trim()
      if (!associationType) {
        throw new Error('An association type is required')
      }

      const searchParams = new URLSearchParams()
      searchParams.append('association_type', associationType)
      if (params.query) searchParams.append('sysparm_query', params.query)
      if (params.limit !== undefined && params.limit !== null) {
        searchParams.append('sysparm_limit', String(params.limit))
      }
      if (params.offset !== undefined && params.offset !== null) {
        searchParams.append('sysparm_offset', String(params.offset))
      }

      return withQueryString(
        `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(changeSysId, 'changeSysId')}/ci`,
        searchParams
      )
    },
    method: 'GET',
    headers: (params) => buildServiceNowHeaders(params),
  },

  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const cis = toRecordArray(data.result)

    return {
      success: true,
      output: {
        cis,
        metadata: { recordCount: cis.length },
      },
    }
  },

  outputs: {
    cis: {
      type: 'array',
      description:
        'Association records. Columns depend on the association type; every field is an object of the form {value, display_value}. ci_item (for affected) or cmdb_ci_service (for impacted and offering) holds the CI or service',
    },
    metadata: {
      type: 'json',
      description: 'Operation metadata',
      properties: {
        recordCount: { type: 'number', description: 'Number of associations returned' },
      },
    },
  },
}
