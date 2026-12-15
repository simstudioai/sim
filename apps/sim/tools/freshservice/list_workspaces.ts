import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_WORKSPACE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListWorkspacesParams,
  FreshserviceWorkspacesPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListWorkspacesTool: ToolConfig<
  FreshserviceListWorkspacesParams,
  FreshserviceWorkspacesPageResponse
> = {
  id: 'freshservice_list_workspaces',
  name: 'Freshservice List Workspaces',
  description: 'List workspaces, and find the primary one.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, '/workspaces', freshservicePage(params)),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        workspaces: toArray(data.workspaces).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_WORKSPACE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    workspaces: {
      type: 'array',
      description: 'Workspaces',
      items: { type: 'object', properties: FRESHSERVICE_WORKSPACE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
