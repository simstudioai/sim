import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELEASE_PROPERTIES } from '@/tools/freshservice/outputs'
import {
  FRESHSERVICE_RELEASE_PARAMS,
  FRESHSERVICE_WORKSPACE_PARAM,
  requireFreshserviceParams,
} from '@/tools/freshservice/params'
import type {
  FreshserviceCreateReleaseParams,
  FreshserviceReleaseResponse,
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

export const freshserviceCreateReleaseTool: ToolConfig<
  FreshserviceCreateReleaseParams,
  FreshserviceReleaseResponse
> = {
  id: 'freshservice_create_release',
  name: 'Freshservice Create Release',
  description: 'Create a release.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...requireFreshserviceParams(FRESHSERVICE_RELEASE_PARAMS, ['subject']),
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/releases'),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        subject: params.subject,
        description: params.description,
        priority: freshserviceNumber(params.priority, 'priority'),
        status: freshserviceNumber(params.status, 'status'),
        release_type: freshserviceNumber(params.releaseType, 'releaseType'),
        planned_start_date: params.plannedStartDate,
        planned_end_date: params.plannedEndDate,
        work_start_date: params.workStartDate,
        work_end_date: params.workEndDate,
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        department_id: freshserviceNumber(params.departmentId, 'departmentId'),
        category: params.category,
        sub_category: params.subCategory,
        item_category: params.itemCategory,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { release: mapFreshservice(data.release ?? data, FRESHSERVICE_RELEASE_PROPERTIES) },
    }
  },
  outputs: {
    release: {
      type: 'object',
      description: 'The release',
      properties: FRESHSERVICE_RELEASE_PROPERTIES,
    },
  },
}
