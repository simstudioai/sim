import { FRESHDESK_CANNED_FOLDER_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAuthParams, FreshdeskCannedFoldersResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListCannedResponseFoldersTool: ToolConfig<
  FreshdeskAuthParams,
  FreshdeskCannedFoldersResponse
> = {
  id: 'freshdesk_list_canned_response_folders',
  name: 'Freshdesk List Canned Response Folders',
  description:
    'List the folders of canned responses (saved reply templates). Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: { ...FRESHDESK_AUTH_PARAMS },
  request: {
    ...FRESHDESK_READ,
    url: (params) => freshdeskUrl(params.domain, '/canned_response_folders'),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      folders: mapFreshdeskList(await response.json(), FRESHDESK_CANNED_FOLDER_PROPERTIES),
    },
  }),
  outputs: {
    folders: {
      type: 'array',
      description: 'Canned response folders',
      items: { type: 'object', properties: FRESHDESK_CANNED_FOLDER_PROPERTIES },
    },
  },
}
