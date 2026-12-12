import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceLifecycleRequestsResponse,
  FreshserviceListLifecycleRequestsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceLifecycleKind,
  freshserviceLifecyclePath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListLifecycleRequestsTool: ToolConfig<
  FreshserviceListLifecycleRequestsParams,
  FreshserviceLifecycleRequestsResponse
> = {
  id: 'freshservice_list_lifecycle_requests',
  name: 'Freshservice List Lifecycle Requests',
  description: 'List onboarding or offboarding requests.',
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
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, freshserviceLifecyclePath(params.requestType)),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requests: toArray(data[`${freshserviceLifecycleKind(params?.requestType)}_requests`]).map(
          (entry) => mapFreshservice(entry, FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    requests: {
      type: 'array',
      description: 'Requests',
      items: { type: 'object', properties: FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES },
    },
  },
}
