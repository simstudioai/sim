import { DELTA_OUTPUTS } from '@/tools/sharepoint/outputs'
import type { SharepointChangesResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import {
  DELTA_PARAMS,
  deltaRequestUrl,
  optionalTrim,
  siteListUrl,
  transformDeltaResponse,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const getListChangesTool: ToolConfig<SharepointToolParams, SharepointChangesResponse> = {
  id: 'sharepoint_get_list_changes',
  name: 'Get SharePoint List Changes',
  description: 'List items added, changed or deleted in a SharePoint list since a previous run',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'sharepoint',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the SharePoint API',
    },
    siteId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The ID of the SharePoint site. Defaults to the root site',
    },
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the list',
    },
    ...DELTA_PARAMS,
  },

  request: {
    url: (params) =>
      deltaRequestUrl(
        params,
        () => `${siteListUrl(optionalTrim(params.siteId) || 'root', params.listId)}/items/delta`
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: transformDeltaResponse,

  outputs: DELTA_OUTPUTS,
}
