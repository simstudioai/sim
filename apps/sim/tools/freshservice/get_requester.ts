import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTER_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceRequesterIdParams,
  FreshserviceRequesterResponse,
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

export const freshserviceGetRequesterTool: ToolConfig<
  FreshserviceRequesterIdParams,
  FreshserviceRequesterResponse
> = {
  id: 'freshservice_get_requester',
  name: 'Freshservice Get Requester',
  description: 'Read a requester by user ID, including whether the account is active.',
  version: '1.0.0',
  effect: 'read',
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
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/requesters/${freshserviceId(params.requesterId, 'requesterId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { requester: mapFreshservice(data.requester, FRESHSERVICE_REQUESTER_PROPERTIES) },
    }
  },
  outputs: {
    requester: {
      type: 'object',
      description: 'The requester',
      properties: FRESHSERVICE_REQUESTER_PROPERTIES,
    },
  },
}
