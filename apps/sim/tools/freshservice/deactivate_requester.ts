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

export const freshserviceDeactivateRequesterTool: ToolConfig<
  FreshserviceRequesterIdParams,
  FreshserviceRequesterIdResponse
> = {
  id: 'freshservice_deactivate_requester',
  name: 'Freshservice Deactivate Requester',
  description:
    'Deactivate a requester. The requester stays on record with active set to false, and Reactivate Requester undoes it.',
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
        `/requesters/${freshserviceId(params.requesterId, 'requesterId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { requesterId: parseFreshserviceId(params?.requesterId) ?? '' },
  }),
  outputs: {
    requesterId: { type: 'string', description: 'ID of the deactivated requester' },
  },
}
