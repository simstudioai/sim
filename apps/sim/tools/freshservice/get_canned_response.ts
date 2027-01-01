import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CANNED_RESPONSE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCannedResponseResponse,
  FreshserviceGetCannedResponseParams,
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

export const freshserviceGetCannedResponseTool: ToolConfig<
  FreshserviceGetCannedResponseParams,
  FreshserviceCannedResponseResponse
> = {
  id: 'freshservice_get_canned_response',
  name: 'Freshservice Get Canned Response',
  description: 'Read a canned response, with its HTML content and attachments.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    cannedResponseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Canned response ID, from List Canned Responses',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/canned_responses/${freshserviceId(params.cannedResponseId, 'cannedResponseId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    // The documented response holds the one canned response under the plural key.
    const cannedResponse = data.canned_responses ?? data.canned_response
    return {
      success: true,
      output: {
        cannedResponse: mapFreshservice(cannedResponse, FRESHSERVICE_CANNED_RESPONSE_PROPERTIES),
      },
    }
  },
  outputs: {
    cannedResponse: {
      type: 'object',
      description: 'The canned response',
      properties: FRESHSERVICE_CANNED_RESPONSE_PROPERTIES,
    },
  },
}
