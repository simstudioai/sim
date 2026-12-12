import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceLifecycleRequestsPageResponse,
  FreshserviceListLifecycleRequestsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceLifecycleKind,
  freshserviceLifecyclePath,
  freshserviceNextPage,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListLifecycleRequestsTool: ToolConfig<
  FreshserviceListLifecycleRequestsParams,
  FreshserviceLifecycleRequestsPageResponse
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
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        freshserviceLifecyclePath(params.requestType),
        freshservicePage(params)
      ),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requests: toArray(data[`${freshserviceLifecycleKind(params?.requestType)}_requests`]).map(
          (entry) => mapFreshservice(entry, FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    requests: {
      type: 'array',
      description: 'Requests',
      items: { type: 'object', properties: FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
