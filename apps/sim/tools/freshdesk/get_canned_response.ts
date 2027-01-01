import { FRESHDESK_CANNED_RESPONSE_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskCannedResponseIdParams,
  FreshdeskCannedResponseResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetCannedResponseTool: ToolConfig<
  FreshdeskCannedResponseIdParams,
  FreshdeskCannedResponseResponse
> = {
  id: 'freshdesk_get_canned_response',
  name: 'Freshdesk Get Canned Response',
  description:
    'Read a canned response. Its content keeps placeholders such as {{ticket.agent.name}}, which Freshdesk fills in only when an agent uses it in the helpdesk.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    cannedResponseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Canned response ID',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(
        params.domain,
        `/canned_responses/${freshdeskId(params.cannedResponseId, 'cannedResponseId')}`
      ),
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
