import { FRESHDESK_AGENT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAgentsResponse, FreshdeskListAgentsParams } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListAgentsTool: ToolConfig<
  FreshdeskListAgentsParams,
  FreshdeskAgentsResponse
> = {
  id: 'freshdesk_list_agents',
  name: 'Freshdesk List Agents',
  description:
    'List agents in alphabetical order, optionally by email, phone or full-time or occasional. Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only the agent with this email address',
    },
    mobile: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only agents with this mobile number',
    },
    phone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only agents with this phone number',
    },
    state: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only fulltime or occasional agents',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/agents', {
        email: params.email?.trim(),
        mobile: params.mobile?.trim(),
        phone: params.phone?.trim(),
        state: params.state?.trim(),
        ...freshdeskPage(params),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      agents: mapFreshdeskList(await response.json(), FRESHDESK_AGENT_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    agents: {
      type: 'array',
      description: 'Agents on this page',
      items: { type: 'object', properties: FRESHDESK_AGENT_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
