import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_AGENT_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_AGENT_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceAgentResponse,
  FreshserviceUpdateAgentParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceAgentBody,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import { requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateAgentTool: ToolConfig<
  FreshserviceUpdateAgentParams,
  FreshserviceAgentResponse
> = {
  id: 'freshservice_update_agent',
  name: 'Freshservice Update Agent',
  description:
    "Change an agent's details, roles or groups. Fields left out stay as they are; roles, groups, departments and workspaces sent replace the current ones. Needs the Manage Agents permission.",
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
    ...FRESHSERVICE_AGENT_PARAMS,
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `/agents/${freshserviceId(params.agentId, 'agentId')}`),
    method: 'PUT',
    body: (params) => requireChanges(freshserviceAgentBody(params)),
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
      description: 'The updated agent',
      properties: FRESHSERVICE_AGENT_PROPERTIES,
    },
  },
}
