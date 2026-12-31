import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_AGENT_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAgentIdParams,
  FreshserviceAgentResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetAgentTool: ToolConfig<
  FreshserviceAgentIdParams,
  FreshserviceAgentResponse
> = {
  id: 'freshservice_get_agent',
  name: 'Freshservice Get Agent',
  description:
    'Read an agent by user ID, including whether the account is active. Needs the Manage Agents permission.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    agentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID of the agent',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/agents/${freshserviceId(params.agentId, 'agentId')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { agent: mapFreshservice(data.agent, FRESHSERVICE_AGENT_PROPERTIES) },
    }
  },
  outputs: {
    agent: {
      type: 'object',
      description: 'The agent',
      properties: FRESHSERVICE_AGENT_PROPERTIES,
    },
  },
}
