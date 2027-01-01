import { FRESHDESK_AGENT_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAgentResponse, FreshdeskAuthParams } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetCurrentAgentTool: ToolConfig<FreshdeskAuthParams, FreshdeskAgentResponse> =
  {
    id: 'freshdesk_get_current_agent',
    name: 'Freshdesk Get Current Agent',
    description: 'Read the agent whose API key the credential uses.',
    version: '1.0.0',
    effect: 'read',
    oauth: FRESHDESK_OAUTH,
    errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
    params: { ...FRESHDESK_AUTH_PARAMS },
    request: {
      ...FRESHDESK_READ,
      url: (params) => freshdeskUrl(params.domain, '/agents/me'),
    },
    transformResponse: async (response) => ({
      success: true,
      output: { agent: mapFreshworksFields(await response.json(), FRESHDESK_AGENT_PROPERTIES) },
    }),
    outputs: {
      agent: { type: 'object', description: 'The agent', properties: FRESHDESK_AGENT_PROPERTIES },
    },
  }
