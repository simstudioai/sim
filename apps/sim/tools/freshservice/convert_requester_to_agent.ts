import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_AGENT_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAgentResponse,
  FreshserviceRequesterIdParams,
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

/** The documented reply can leave out `active`, which then maps to null. */
const CONVERTED_AGENT_PROPERTIES = {
  ...FRESHSERVICE_AGENT_PROPERTIES,
  active: { ...FRESHSERVICE_AGENT_PROPERTIES.active, nullable: true },
}

export const freshserviceConvertRequesterToAgentTool: ToolConfig<
  FreshserviceRequesterIdParams,
  FreshserviceAgentResponse
> = {
  id: 'freshservice_convert_requester_to_agent',
  name: 'Freshservice Convert Requester to Agent',
  description:
    'Turn a requester into an occasional agent with no group memberships, keeping the same user ID; the roles they get are in the result. The requester needs a primary email, and their secondary emails are removed.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requesterId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Requester ID',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/requesters/${freshserviceId(params.requesterId, 'requesterId')}/convert_to_agent`
      ),
    method: 'PUT',
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { agent: mapFreshservice(data.agent, CONVERTED_AGENT_PROPERTIES) },
    }
  },
  outputs: {
    agent: {
      type: 'object',
      description: 'The person, now an occasional agent',
      properties: CONVERTED_AGENT_PROPERTIES,
    },
  },
}
