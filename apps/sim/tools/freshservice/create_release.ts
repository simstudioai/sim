import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELEASE_PROPERTIES } from '@/tools/freshservice/outputs'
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
    subject: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Subject',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description; HTML is allowed',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 low, 2 medium, 3 high, 4 urgent',
    },
    status: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 open, 2 on hold, 3 in progress, 4 incomplete, 5 completed',
    },
    releaseType: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: '1 minor, 2 standard, 3 major, 4 emergency',
    },
    plannedStartDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Planned start (ISO 8601)',
    },
    plannedEndDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Planned end (ISO 8601)',
    },
    workStartDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When work started (ISO 8601)',
    },
    workEndDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'When work ended (ISO 8601)',
    },
    agentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the agent to assign',
    },
    groupId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the group to assign',
    },
    departmentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Department ID',
    },
    category: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Category',
    },
    subCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sub-category',
    },
    itemCategory: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Item category',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom field values by field name, from List Record Fields',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/releases'),
    method: 'POST',
    body: (params) => {
      const body = freshserviceBody({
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
      })
      return body
    },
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
