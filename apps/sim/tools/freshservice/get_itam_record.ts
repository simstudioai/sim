import { toRecord } from '@sim/utils/object'
import type {
  FreshserviceGetItamRecordParams,
  FreshserviceItamRecordResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceItamKind,
  freshserviceList,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetItamRecordTool: ToolConfig<
  FreshserviceGetItamRecordParams,
  FreshserviceItamRecordResponse
> = {
  id: 'freshservice_get_itam_record',
  name: 'Freshservice Get IT Asset Management Record',
  description:
    'Read an asset or device in the IT Asset Management API, for accounts created after 31 March 2026.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'assets (default) or devices',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Asset or device ID',
    },
    includeCols: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated properties to return, such as name,serial_no',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/itam/${freshserviceItamKind(params.recordType)}/${freshserviceId(params.recordId, 'recordId')}`,
        {
          include_cols: freshserviceList(params.includeCols, 'includeCols')?.join(','),
        }
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { record: toRecord(await response.json()) },
  }),
  outputs: {
    record: {
      type: 'json',
      description: 'The asset or device, with the fields Freshservice returns for it',
    },
  },
}
