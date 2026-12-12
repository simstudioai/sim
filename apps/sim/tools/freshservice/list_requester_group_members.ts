import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_MEMBER_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRequesterGroupMembersParams,
  FreshserviceMembersPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRequesterGroupMembersTool: ToolConfig<
  FreshserviceListRequesterGroupMembersParams,
  FreshserviceMembersPageResponse
> = {
  id: 'freshservice_list_requester_group_members',
  name: 'Freshservice List Requester Group Members',
  description: 'List the members of a requester group.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requesterGroupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Requester group ID',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/requester_groups/${freshserviceId(params.requesterGroupId, 'requesterGroupId')}/members`,
        freshservicePage(params)
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        members: toArray(data.requesters).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_MEMBER_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    members: {
      type: 'array',
      description: 'Members on this page',
      items: { type: 'object', properties: FRESHSERVICE_MEMBER_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
