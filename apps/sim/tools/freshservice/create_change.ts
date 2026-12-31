import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CHANGE_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_CHANGE_PARAMS,
  FRESHSERVICE_WORKSPACE_PARAM,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
import type {
  FreshserviceChangeResponse,
  FreshserviceCreateChangeParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateChangeTool: ToolConfig<
  FreshserviceCreateChangeParams,
  FreshserviceChangeResponse
> = {
  id: 'freshservice_create_change',
  name: 'Freshservice Create Change',
  description: 'Create a change.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...requireFreshserviceParams(FRESHSERVICE_CHANGE_PARAMS, [
      'priority',
      'status',
      'impact',
      'risk',
      'changeType',
    ]),
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/changes'),
    method: 'POST',
    body: (params) => {
      const body = freshserviceBody({
        subject: params.subject,
        description: params.description,
        email: params.email?.trim(),
        requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
        priority: freshserviceNumber(params.priority, 'priority'),
        status: freshserviceNumber(params.status, 'status'),
        impact: freshserviceNumber(params.impact, 'impact'),
        risk: freshserviceNumber(params.risk, 'risk'),
        change_type: freshserviceNumber(params.changeType, 'changeType'),
        planned_start_date: params.plannedStartDate,
        planned_end_date: params.plannedEndDate,
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        department_id: freshserviceNumber(params.departmentId, 'departmentId'),
        category: params.category,
        sub_category: params.subCategory,
        item_category: params.itemCategory,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      })
      if (!body.email && !body.requester_id) {
        throw new Error('Provide the email or requesterId of the person raising it')
      }
      return body
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { change: mapFreshservice(data.change, FRESHSERVICE_CHANGE_PROPERTIES) },
    }
  },
  outputs: {
    change: {
      type: 'object',
      description: 'The change',
      properties: FRESHSERVICE_CHANGE_PROPERTIES,
    },
  },
}
