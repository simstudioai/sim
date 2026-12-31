import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELEASE_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_RELEASE_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceReleaseResponse,
  FreshserviceUpdateReleaseParams,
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

export const freshserviceUpdateReleaseTool: ToolConfig<
  FreshserviceUpdateReleaseParams,
  FreshserviceReleaseResponse
> = {
  id: 'freshservice_update_release',
  name: 'Freshservice Update Release',
  description: 'Change the fields of a release. Fields left out stay as they are.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    releaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release ID',
    },
    ...FRESHSERVICE_RELEASE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/releases/${freshserviceId(params.releaseId, 'releaseId')}`),
    method: 'PUT',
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
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { release: mapFreshservice(data.release, FRESHSERVICE_RELEASE_PROPERTIES) },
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
