import { FRESHDESK_CANNED_RESPONSE_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskCannedResponseResponse,
  FreshdeskCreateCannedResponseParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskIds,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksBody,
  freshworksNumericId,
  freshworksWholeNumber,
  mapFreshworksFields,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskCreateCannedResponseTool: ToolConfig<
  FreshdeskCreateCannedResponseParams,
  FreshdeskCannedResponseResponse
> = {
  id: 'freshdesk_create_canned_response',
  name: 'Freshdesk Create Canned Response',
  description: 'Save a new canned response (reply template) in a folder. Needs an admin API key.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Title of the canned response',
    },
    contentHtml: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Content as HTML',
    },
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the folder to save it in',
    },
    visibleTo: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'Who can use it: 0 all agents, 1 only you, 2 selected groups',
    },
    groupIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated IDs of the groups that can use it, when visibleTo is 2',
    },
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/canned_responses'),
    method: 'POST',
    body: (params) => {
      const visibility = freshworksWholeNumber(params.visibleTo, 'visibleTo')
      if (visibility === undefined || ![0, 1, 2].includes(visibility)) {
        throw new Error('visibleTo must be 0, 1 or 2')
      }
      const groupIds = freshdeskIds(params.groupIds, 'groupIds')
      if (visibility === 2 && !groupIds?.length) {
        throw new Error('groupIds is required when visibleTo is 2')
      }
      return freshworksBody({
        title: params.title,
        content_html: params.contentHtml,
        folder_id: freshworksNumericId(freshdeskId(params.folderId, 'folderId'), 'folderId'),
        visibility,
        group_ids: visibility === 2 ? groupIds : undefined,
      })
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      cannedResponse: mapFreshworksFields(
        await response.json(),
        FRESHDESK_CANNED_RESPONSE_PROPERTIES
      ),
    },
  }),
  outputs: {
    cannedResponse: {
      type: 'object',
      description: 'The canned response',
      properties: FRESHDESK_CANNED_RESPONSE_PROPERTIES,
    },
  },
}
