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
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceReactivateAgentTool: ToolConfig<
  FreshserviceAgentIdParams,
  FreshserviceAgentResponse
> = {
  id: 'freshservice_reactivate_agent',
  name: 'Freshservice Reactivate Agent',
  description: 'Reactivate a deactivated agent. Needs the Manage Agents permission.',
  version: '1.0.0',
  effect: 'write',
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
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/agents/${freshserviceId(params.agentId, 'agentId')}/reactivate`
      ),
    method: 'PUT',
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
      description: 'The reactivated agent',
      properties: FRESHSERVICE_AGENT_PROPERTIES,
    },
  },
}
