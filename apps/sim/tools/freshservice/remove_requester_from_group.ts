import type {
  FreshserviceRemoveRequesterFromGroupParams,
  FreshserviceRequesterIdResponse,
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

export const freshserviceRemoveRequesterFromGroupTool: ToolConfig<
  FreshserviceRemoveRequesterFromGroupParams,
  FreshserviceRequesterIdResponse
> = {
  id: 'freshservice_remove_requester_from_group',
  name: 'Freshservice Remove Requester from Group',
  description: 'Remove a requester from a requester group.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requesterGroupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Requester group ID',
    },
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
        `/requester_groups/${freshserviceId(params.requesterGroupId, 'requesterGroupId')}/members/${freshserviceId(params.requesterId, 'requesterId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { requesterId: parseFreshserviceId(params?.requesterId) ?? '' },
  }),
  outputs: {
    requesterId: { type: 'string', description: 'ID of the requester' },
  },
}
