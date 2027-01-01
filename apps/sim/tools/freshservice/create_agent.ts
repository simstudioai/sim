import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_AGENT_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_AGENT_PARAMS, requireFreshserviceParams } from '@/tools/freshservice/params'
import type {
  FreshserviceAgentResponse,
  FreshserviceCreateAgentParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceAgentBody,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateAgentTool: ToolConfig<
  FreshserviceCreateAgentParams,
  FreshserviceAgentResponse
> = {
  id: 'freshservice_create_agent',
  name: 'Freshservice Create Agent',
  description:
    'Add an agent, full-time by default. To make an existing requester an agent, use Convert Requester to Agent. Needs the Manage Agents permission.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...requireFreshserviceParams(FRESHSERVICE_AGENT_PARAMS, ['firstName', 'email']),
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, '/agents'),
    method: 'POST',
    body: (params) => freshserviceAgentBody(params),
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
      description: 'The new agent',
      properties: FRESHSERVICE_AGENT_PROPERTIES,
    },
  },
}
