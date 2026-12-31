import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_FIELD_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceFieldsResponse,
  FreshserviceGetLifecycleFormParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceLifecyclePath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetLifecycleFormTool: ToolConfig<
  FreshserviceGetLifecycleFormParams,
  FreshserviceFieldsResponse
> = {
  id: 'freshservice_get_lifecycle_form',
  name: 'Freshservice Get Lifecycle Form',
  description: 'Read the fields an onboarding or offboarding request takes.',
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
    url: (params) =>
      freshserviceUrl(params.domain, `${freshserviceLifecyclePath(params.requestType)}/form`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(data.fields).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_LIFECYCLE_FIELD_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    fields: {
      type: 'array',
      description: 'Form fields',
      items: { type: 'object', properties: FRESHSERVICE_LIFECYCLE_FIELD_PROPERTIES },
    },
  },
}
