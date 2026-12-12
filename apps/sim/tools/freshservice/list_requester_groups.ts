import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_GROUP_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRequesterGroupsParams,
  FreshserviceRequesterGroupsPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRequesterGroupsTool: ToolConfig<
  FreshserviceListRequesterGroupsParams,
  FreshserviceRequesterGroupsPageResponse
> = {
  id: 'freshservice_list_requester_groups',
  name: 'Freshservice List Requester Groups',
  description: 'List requester groups.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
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
    url: (params) => freshserviceUrl(params.domain, '/requester_groups', freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requesterGroups: toArray(data.requester_groups).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_REQUESTER_GROUP_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    requesterGroups: {
      type: 'array',
      description: 'Requester groups on this page',
      items: { type: 'object', properties: FRESHSERVICE_REQUESTER_GROUP_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
