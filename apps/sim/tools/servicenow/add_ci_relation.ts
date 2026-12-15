import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  buildCiUrl,
  ciClassParam,
  ciOutputs,
  ciRelationParams,
  ciSourceParam,
  parseCiRelations,
  requireCiSource,
  transformCiResponse,
} from '@/tools/servicenow/create_ci'
import { authParams } from '@/tools/servicenow/params'
import type { ServiceNowAddCiRelationParams, ServiceNowCiResponse } from '@/tools/servicenow/types'
import { buildServiceNowHeaders } from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const addCiRelationTool: ToolConfig<ServiceNowAddCiRelationParams, ServiceNowCiResponse> = {
  id: 'servicenow_add_ci_relation',
  name: 'Add ServiceNow CI Relations',
  description:
    'Add inbound and/or outbound relations to an existing configuration item through the CMDB Instance API. The specified CI is the parent. Returns the CI with all its relations.',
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
      description: 'sys_id of the configuration item to add relations to.',
    },
    ...ciSourceParam,
    ...ciRelationParams,
  },

  request: {
    url: (params) => buildCiUrl(params, { sysId: true, suffix: '/relation' }),
    method: 'POST',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const inbound = parseCiRelations(params.inboundRelations, 'inboundRelations')
      const outbound = parseCiRelations(params.outboundRelations, 'outboundRelations')
      if (!inbound && !outbound) {
        throw new Error('Provide at least one inbound or outbound relation')
      }
      const body: Record<string, unknown> = { source: requireCiSource(params.source) }
      if (inbound) body.inbound_relations = inbound
      if (outbound) body.outbound_relations = outbound
      return body
    },
  },

  transformResponse: transformCiResponse,

  outputs: ciOutputs,
}
