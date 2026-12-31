import type {
  FreshserviceRequesterIdParams,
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

export const freshserviceForgetRequesterTool: ToolConfig<
  FreshserviceRequesterIdParams,
  FreshserviceRequesterIdResponse
> = {
  id: 'freshservice_forget_requester',
  name: 'Freshservice Forget Requester',
  description:
    'Permanently delete a requester and every ticket they requested, such as for a data erasure request. This cannot be undone; Deactivate Requester keeps the record instead.',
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
        `/requesters/${freshserviceId(params.requesterId, 'requesterId')}/forget`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { requesterId: parseFreshserviceId(params?.requesterId) ?? '' },
  }),
  outputs: {
    requesterId: { type: 'string', description: 'ID of the deleted requester' },
  },
}
