import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_PROBLEM_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_PROBLEM_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceProblemResponse,
  FreshserviceUpdateProblemParams,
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

export const freshserviceUpdateProblemTool: ToolConfig<
  FreshserviceUpdateProblemParams,
  FreshserviceProblemResponse
> = {
  id: 'freshservice_update_problem',
  name: 'Freshservice Update Problem',
  description: 'Change the fields of a problem. Fields left out stay as they are.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    problemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Problem ID',
    },
    ...FRESHSERVICE_PROBLEM_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/problems/${freshserviceId(params.problemId, 'problemId')}`),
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
      }),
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
