import type {
  FreshserviceAgentIdParams,
  FreshserviceAgentIdResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceForgetAgentTool: ToolConfig<
  FreshserviceAgentIdParams,
  FreshserviceAgentIdResponse
> = {
  id: 'freshservice_forget_agent',
  name: 'Freshservice Forget Agent',
  description:
    'Permanently delete an agent and every ticket they requested, such as for a data erasure request. This cannot be undone; Deactivate Agent keeps the record instead. Needs the Manage Agents permission.',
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
      freshserviceUrl(params.domain, `/agents/${freshserviceId(params.agentId, 'agentId')}/forget`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { agentId: parseFreshserviceId(params?.agentId) ?? '' },
  }),
  outputs: {
    agentId: { type: 'string', description: 'User ID of the deleted agent' },
  },
}
