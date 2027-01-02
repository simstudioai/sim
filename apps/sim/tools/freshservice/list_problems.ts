import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_PROBLEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListProblemsParams,
  FreshserviceProblemsPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListProblemsTool: ToolConfig<
  FreshserviceListProblemsParams,
  FreshserviceProblemsPageResponse
> = {
  id: 'freshservice_list_problems',
  name: 'Freshservice List Problems',
  description: 'List problems.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    filterName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Ready-made filter: my_open, unassigned, closed, change_requested, known_error, deleted or all',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only problems reported by this user ID',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only problems reported by the person with this email address',
    },
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only problems changed after this time (ISO 8601)',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted, or 0 for every workspace',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/problems', {
        filter_name: params.filterName?.trim() || undefined,
        requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
        email: params.email?.trim() || undefined,
        updated_since: params.updatedSince?.trim() || undefined,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        problems: toArray(data.problems).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_PROBLEM_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    problems: {
      type: 'array',
      description: 'Problems on this page',
      items: { type: 'object', properties: FRESHSERVICE_PROBLEM_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
