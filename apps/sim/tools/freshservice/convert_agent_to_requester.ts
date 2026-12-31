import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAgentIdParams,
  FreshserviceRequesterResponse,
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

export const freshserviceConvertAgentToRequesterTool: ToolConfig<
  FreshserviceAgentIdParams,
  FreshserviceRequesterResponse
> = {
  id: 'freshservice_convert_agent_to_requester',
  name: 'Freshservice Convert Agent to Requester',
  description:
    'Turn an agent into a requester, keeping the same user ID. Needs the Manage Agents permission.',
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
        `/agents/${freshserviceId(params.agentId, 'agentId')}/convert_to_requester`
      ),
    method: 'PUT',
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const requester = mapFreshservice(data.requester, FRESHSERVICE_REQUESTER_PROPERTIES)
    // Freshservice sends an empty string here when there are no other addresses.
    if (!Array.isArray(requester.secondaryEmails)) requester.secondaryEmails = []
    return { success: true, output: { requester } }
  },
  outputs: {
    requester: {
      type: 'object',
      description: 'The person, now a requester',
      properties: FRESHSERVICE_REQUESTER_PROPERTIES,
    },
  },
}
