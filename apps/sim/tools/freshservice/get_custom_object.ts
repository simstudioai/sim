import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CUSTOM_OBJECT_DETAIL_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCustomObjectResponse,
  FreshserviceGetCustomObjectParams,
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

export const freshserviceGetCustomObjectTool: ToolConfig<
  FreshserviceGetCustomObjectParams,
  FreshserviceCustomObjectResponse
> = {
  id: 'freshservice_get_custom_object',
  name: 'Freshservice Get Custom Object',
  description:
    'Read a custom object with its fields and dropdown choices, to know what a record takes.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    customObjectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Custom object ID, from List Custom Objects',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/objects/${freshserviceId(params.customObjectId, 'customObjectId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        customObject: mapFreshservice(
          data.custom_object,
          FRESHSERVICE_CUSTOM_OBJECT_DETAIL_PROPERTIES
        ),
      },
    }
  },
  outputs: {
    customObject: {
      type: 'object',
      description: 'The custom object',
      properties: FRESHSERVICE_CUSTOM_OBJECT_DETAIL_PROPERTIES,
    },
  },
}
