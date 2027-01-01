import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CANNED_RESPONSE_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_WORKSPACE_PARAM } from '@/tools/freshservice/params'
import type {
  FreshserviceCannedResponsesResponse,
  FreshserviceListCannedResponsesParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListCannedResponsesTool: ToolConfig<
  FreshserviceListCannedResponsesParams,
  FreshserviceCannedResponsesResponse
> = {
  id: 'freshservice_list_canned_responses',
  name: 'Freshservice List Canned Responses',
  description:
    'List canned responses, the saved replies agents reuse, from one folder or the whole workspace.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only responses in this folder, from List Canned Response Folders; 0 is the Personal folder',
    },
    workspaceId: {
      ...FRESHSERVICE_WORKSPACE_PARAM,
      description:
        'Workspace ID, when no folder is given; 1 returns the global canned responses. The primary workspace when omitted',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => {
      const page = freshservicePage(params)
      const folder = String(params.folderId ?? '').trim()
      if (folder) {
        // The Personal folder has ID 0, which freshserviceId refuses.
        const folderId = folder === '0' ? folder : freshserviceId(folder, 'folderId')
        return freshserviceUrl(
          params.domain,
          `/canned_response_folders/${folderId}/canned_responses`,
          page
        )
      }
      return freshserviceUrl(params.domain, '/canned_responses', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...page,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        cannedResponses: toArray(data.canned_responses).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_CANNED_RESPONSE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    cannedResponses: {
      type: 'array',
      description: 'Canned responses on this page',
      items: { type: 'object', properties: FRESHSERVICE_CANNED_RESPONSE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
