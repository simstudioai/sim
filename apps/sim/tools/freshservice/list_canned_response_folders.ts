import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CANNED_RESPONSE_FOLDER_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_WORKSPACE_PARAM } from '@/tools/freshservice/params'
import type {
  FreshserviceCannedResponseFoldersResponse,
  FreshserviceListCannedResponseFoldersParams,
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

export const freshserviceListCannedResponseFoldersTool: ToolConfig<
  FreshserviceListCannedResponseFoldersParams,
  FreshserviceCannedResponseFoldersResponse
> = {
  id: 'freshservice_list_canned_response_folders',
  name: 'Freshservice List Canned Response Folders',
  description: 'List the folders of canned responses.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/canned_response_folders', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        cannedResponseFolders: toArray(data.canned_response_folders).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_CANNED_RESPONSE_FOLDER_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    cannedResponseFolders: {
      type: 'array',
      description: 'Canned response folders on this page',
      items: { type: 'object', properties: FRESHSERVICE_CANNED_RESPONSE_FOLDER_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
