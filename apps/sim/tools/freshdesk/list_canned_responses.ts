import { FRESHDESK_CANNED_RESPONSE_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskCannedResponsesResponse,
  FreshdeskFolderIdParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListCannedResponsesTool: ToolConfig<
  FreshdeskFolderIdParams,
  FreshdeskCannedResponsesResponse
> = {
  id: 'freshdesk_list_canned_responses',
  name: 'Freshdesk List Canned Responses',
  description: 'List the canned responses in a folder, with their content. Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the canned response folder',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/canned_response_folders/${freshdeskId(params.folderId, 'folderId')}/responses`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      cannedResponses: mapFreshdeskList(
        await response.json(),
        FRESHDESK_CANNED_RESPONSE_PROPERTIES
      ),
    },
  }),
  outputs: {
    cannedResponses: {
      type: 'array',
      description: 'Canned responses in the folder',
      items: { type: 'object', properties: FRESHDESK_CANNED_RESPONSE_PROPERTIES },
    },
  },
}
