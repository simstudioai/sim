import type {
  FreshserviceCustomObjectRecordIdResponse,
  FreshserviceDeleteCustomObjectRecordParams,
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

export const freshserviceDeleteCustomObjectRecordTool: ToolConfig<
  FreshserviceDeleteCustomObjectRecordParams,
  FreshserviceCustomObjectRecordIdResponse
> = {
  id: 'freshservice_delete_custom_object_record',
  name: 'Freshservice Delete Custom Object Record',
  description: 'Delete a record from a custom object.',
  version: '1.0.0',
  effect: 'write',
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
    customObjectRecordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record ID, the bo_display_id of the record',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/objects/${freshserviceId(params.customObjectId, 'customObjectId')}/records/${freshserviceId(params.customObjectRecordId, 'customObjectRecordId')}`
      ),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { customObjectRecordId: parseFreshserviceId(params?.customObjectRecordId) ?? '' },
  }),
  outputs: {
    customObjectRecordId: { type: 'string', description: 'ID of the deleted record' },
  },
}
