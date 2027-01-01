import { toRecord } from '@sim/utils/object'
import type {
  FreshserviceCustomObjectRecordParams,
  FreshserviceCustomObjectRecordResponse,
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

export const freshserviceCreateCustomObjectRecordTool: ToolConfig<
  FreshserviceCustomObjectRecordParams,
  FreshserviceCustomObjectRecordResponse
> = {
  id: 'freshservice_create_custom_object_record',
  name: 'Freshservice Create Custom Object Record',
  description: 'Add a record to a custom object.',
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
    recordData: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Field values by field name, from Get Custom Object, such as {"item_name": "1011125282", "vendor_information": "sales@example.com"}. Lookup fields take the ID of the linked record',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/objects/${freshserviceId(params.customObjectId, 'customObjectId')}/records`
      ),
    method: 'POST',
    body: (params) => ({ data: freshserviceRecordData(params.recordData) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return { success: true, output: { record: toRecord(toRecord(data.custom_object).data) } }
  },
  outputs: {
    record: {
      type: 'json',
      description: 'The new record by field name; bo_display_id is its record ID',
    },
  },
}
