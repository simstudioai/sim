import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_PROBLEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceGetProblemParams,
  FreshserviceProblemResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetProblemTool: ToolConfig<
  FreshserviceGetProblemParams,
  FreshserviceProblemResponse
> = {
  id: 'freshservice_get_problem',
  name: 'Freshservice Get Problem',
  description: 'Read a problem by ID.',
  version: '1.0.0',
  effect: 'read',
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
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/problems/${freshserviceId(params.problemId, 'problemId')}`),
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
