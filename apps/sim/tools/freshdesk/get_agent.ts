import { FRESHDESK_AGENT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAgentIdParams, FreshdeskAgentResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetAgentTool: ToolConfig<FreshdeskAgentIdParams, FreshdeskAgentResponse> = {
  id: 'freshdesk_get_agent',
  name: 'Freshdesk Get Agent',
  description: 'Read an agent by user ID. Needs an admin API key.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    agentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID of the agent',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, `/agents/${freshdeskId(params.agentId, 'agentId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { agent: mapFreshworksFields(await response.json(), FRESHDESK_AGENT_PROPERTIES) },
  }),
  outputs: {
    agent: { type: 'object', description: 'The agent', properties: FRESHDESK_AGENT_PROPERTIES },
  },
}
