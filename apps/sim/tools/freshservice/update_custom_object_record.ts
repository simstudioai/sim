import { toRecord } from '@sim/utils/object'
import type {
  FreshserviceCustomObjectRecordResponse,
  FreshserviceUpdateCustomObjectRecordParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceId,
  freshserviceRecordData,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateCustomObjectRecordTool: ToolConfig<
  FreshserviceUpdateCustomObjectRecordParams,
  FreshserviceCustomObjectRecordResponse
> = {
  id: 'freshservice_update_custom_object_record',
  name: 'Freshservice Update Custom Object Record',
  description: 'Change fields of a custom object record. Fields left out stay as they are.',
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
    recordData: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Field values to change by field name, such as {"category_dd1": "Hardware"}. Lookup fields take the ID of the linked record',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/objects/${freshserviceId(params.customObjectId, 'customObjectId')}/records/${freshserviceId(params.customObjectRecordId, 'customObjectRecordId')}`
      ),
    method: 'PUT',
    body: (params) => ({ data: freshserviceRecordData(params.recordData) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return { success: true, output: { record: toRecord(toRecord(data.custom_object).data) } }
  },
  outputs: {
    record: {
      type: 'json',
      description: 'The updated record by field name; bo_display_id is its record ID',
    },
  },
}
