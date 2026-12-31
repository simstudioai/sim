import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceGetLifecycleRequestParams,
  FreshserviceLifecycleRequestResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceLifecycleKind,
  freshserviceLifecyclePath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetLifecycleRequestTool: ToolConfig<
  FreshserviceGetLifecycleRequestParams,
  FreshserviceLifecycleRequestResponse
> = {
  id: 'freshservice_get_lifecycle_request',
  name: 'Freshservice Get Lifecycle Request',
  description: 'Read an onboarding or offboarding request.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requestType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'onboarding (default) or offboarding',
    },
    requestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Request ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceLifecyclePath(params.requestType)}/${freshserviceId(params.requestId, 'requestId')}`
      ),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        request: mapFreshservice(
          data[`${freshserviceLifecycleKind(params?.requestType)}_request`],
          FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES
        ),
      },
    }
  },
  outputs: {
    request: {
      type: 'object',
      description: 'The request',
      properties: FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES,
    },
  },
}
