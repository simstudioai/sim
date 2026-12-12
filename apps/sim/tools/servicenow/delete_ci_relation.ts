import { buildCiUrl, ciClassParam } from '@/tools/servicenow/create_ci'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowDeleteCiRelationParams,
  ServiceNowDeleteCiRelationResponse,
} from '@/tools/servicenow/types'
import { buildServiceNowHeaders, throwServiceNowError } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteCiRelationTool: ToolConfig<
  ServiceNowDeleteCiRelationParams,
  ServiceNowDeleteCiRelationResponse
> = {
  id: 'servicenow_delete_ci_relation',
  name: 'Delete ServiceNow CI Relation',
  description:
    'Delete one relation of a configuration item through the CMDB Instance API. Get the relation sys_id from the inboundRelations or outboundRelations of Get ServiceNow Configuration Item.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,

  params: {
    ...authParams,
    ...ciClassParam,
    sysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the configuration item the relation belongs to.',
    },
    relationSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the relation to delete (the relation record on cmdb_rel_ci).',
    },
  },

  request: {
    url: (params) => {
      const relationSysId = params.relationSysId?.trim()
      if (!relationSysId) throw new Error('A relation sys_id is required')
      return buildCiUrl(params, {
        sysId: true,
        suffix: `/relation/${safeUrlPathSegment(relationSysId, 'relationSysId')}`,
      })
    },
    method: 'DELETE',
    headers: (params) => buildServiceNowHeaders(params),
  },

  /** The API documents no response body, so a success is never parsed. */
  transformResponse: async (response: Response) => {
    if (!response.ok) await throwServiceNowError(response)
    return { success: true, output: { success: true } }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the relation was deleted' },
  },
}
