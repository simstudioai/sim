import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_PROBLEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCreateProblemParams,
  FreshserviceProblemResponse,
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

export const freshserviceCreateProblemTool: ToolConfig<
  FreshserviceCreateProblemParams,
  FreshserviceProblemResponse
> = {
  id: 'freshservice_create_problem',
  name: 'Freshservice Create Problem',
  description: 'Create a problem.',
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
      required: true,
      visibility: 'user-or-llm',
      description: 'Description; HTML is allowed',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email of the person raising it',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the person raising it, instead of an email',
    },
    priority: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: '1 low, 2 medium, 3 high, 4 urgent',
    },
    status: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: '1 open, 2 change requested, 3 closed',
    },
    impact: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: '1 low, 2 medium, 3 high',
    },
    dueBy: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'When it is due (ISO 8601)',
    },
    knownError: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether it is a known error',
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
    analysisFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cause, symptom and impact, as {"problem_cause": {"description": "..."}, ...}',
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
    url: (params) => freshserviceUrl(params.domain, '/problems'),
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
        due_by: params.dueBy,
        known_error: params.knownError,
        agent_id: freshserviceNumber(params.agentId, 'agentId'),
        group_id: freshserviceNumber(params.groupId, 'groupId'),
        department_id: freshserviceNumber(params.departmentId, 'departmentId'),
        category: params.category,
        sub_category: params.subCategory,
        item_category: params.itemCategory,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        analysis_fields: freshserviceObject(params.analysisFields, 'analysisFields'),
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
      output: { problem: mapFreshservice(data.problem, FRESHSERVICE_PROBLEM_PROPERTIES) },
    }
  },
  outputs: {
    problem: {
      type: 'object',
      description: 'The problem',
      properties: FRESHSERVICE_PROBLEM_PROPERTIES,
    },
  },
}
