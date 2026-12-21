import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CHANGE_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_CHANGE_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceChangeResponse,
  FreshserviceUpdateChangeParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateChangeTool: ToolConfig<
  FreshserviceUpdateChangeParams,
  FreshserviceChangeResponse
> = {
  id: 'freshservice_update_change',
  name: 'Freshservice Update Change',
  description: 'Change the fields of a change. Fields left out stay as they are.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    changeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Change ID',
    },
    ...FRESHSERVICE_CHANGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/changes/${freshserviceId(params.changeId, 'changeId')}`),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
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
      }),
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
