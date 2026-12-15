import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  buildCiUrl,
  ciClassParam,
  ciOutputs,
  ciSourceParam,
  requireCiSource,
  transformCiResponse,
} from '@/tools/servicenow/create_ci'
import { authParams } from '@/tools/servicenow/params'
import type { ServiceNowCiResponse, ServiceNowUpdateCiParams } from '@/tools/servicenow/types'
import { buildServiceNowHeaders, parseJsonObjectParam } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const updateCiTool: ToolConfig<ServiceNowUpdateCiParams, ServiceNowCiResponse> = {
  id: 'servicenow_update_ci',
  name: 'Update ServiceNow Configuration Item',
  description:
    'Update attributes on an existing configuration item through the CMDB Instance API (PATCH). Only the attributes you pass change; relations are not created, updated, or deleted.',
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    ...ciClassParam,
    sysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the configuration item to update.',
    },
    ...ciSourceParam,
    attributes: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Attributes to set, as a JSON object of column names to values (e.g., {"firewall_status": "Active", "used_for": "Production"}). The available columns depend on the CMDB class; use Get ServiceNow CMDB Class to list them.',
    },
  },

  request: {
    url: (params) => buildCiUrl(params, { sysId: true }),
    method: 'PATCH',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const attributes = parseJsonObjectParam(params.attributes, 'attributes')
      if (!attributes || Object.keys(attributes).length === 0) {
        throw new Error('attributes must name at least one field to update')
      }
      return { attributes, source: requireCiSource(params.source) }
    },
  },

  transformResponse: transformCiResponse,

  outputs: ciOutputs,
}
