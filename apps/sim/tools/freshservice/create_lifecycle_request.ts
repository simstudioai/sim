import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCreateLifecycleRequestParams,
  FreshserviceLifecycleRequestResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceLifecycleKind,
  freshserviceLifecyclePath,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateLifecycleRequestTool: ToolConfig<
  FreshserviceCreateLifecycleRequestParams,
  FreshserviceLifecycleRequestResponse
> = {
  id: 'freshservice_create_lifecycle_request',
  name: 'Freshservice Create Lifecycle Request',
  description: 'Raise an onboarding or offboarding request.',
  version: '1.0.0',
  effect: 'write',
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
    fields: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: 'Form values by field name, from Get Lifecycle Form',
    },
    initiatorId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID to raise it for; the API key must belong to an admin',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, freshserviceLifecyclePath(params.requestType)),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        initiator_id: freshserviceNumber(params.initiatorId, 'initiatorId'),
        fields: freshserviceObject(params.fields, 'fields'),
      }),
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
