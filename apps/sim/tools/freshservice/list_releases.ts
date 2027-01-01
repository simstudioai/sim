import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELEASE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListReleasesParams,
  FreshserviceReleasesPageResponse,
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

export const freshserviceListReleasesTool: ToolConfig<
  FreshserviceListReleasesParams,
  FreshserviceReleasesPageResponse
> = {
  id: 'freshservice_list_releases',
  name: 'Freshservice List Releases',
  description: 'List releases.',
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
      description: 'Ready-made filter: all, my_open, unassigned, completed, incompleted or deleted',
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
      freshserviceUrl(params.domain, '/releases', {
        filter_name: params.filterName?.trim() || undefined,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        releases: toArray(data.releases).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_RELEASE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    releases: {
      type: 'array',
      description: 'Releases on this page',
      items: { type: 'object', properties: FRESHSERVICE_RELEASE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
