import { toArray, toRecord } from '@sim/utils/object'
import type {
  FreshserviceItamRecordsResponse,
  FreshserviceListItamRecordsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceItamKind,
  freshserviceList,
  freshserviceNextPageFromMeta,
  freshservicePage,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListItamRecordsTool: ToolConfig<
  FreshserviceListItamRecordsParams,
  FreshserviceItamRecordsResponse
> = {
  id: 'freshservice_list_itam_records',
  name: 'Freshservice List IT Asset Management Records',
  description:
    'List assets or devices in the IT Asset Management API, for accounts created after 31 March 2026.',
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
    includeCols: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated properties to return, such as name,serial_no',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
    },
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 100 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/itam/${freshserviceItamKind(params.recordType)}`, {
        include_cols: freshserviceList(params.includeCols)?.join(','),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const meta = toRecord(data.meta)
    return {
      success: true,
      output: {
        records: toArray(data[freshserviceItamKind(params?.recordType)]).map(toRecord),
        total: typeof meta.total_count === 'number' ? meta.total_count : null,
        nextPage: freshserviceNextPageFromMeta({
          current_page: meta.page,
          total_pages:
            typeof meta.total_count === 'number' &&
            typeof meta.per_page === 'number' &&
            meta.per_page > 0
              ? Math.ceil(meta.total_count / meta.per_page)
              : undefined,
        }),
      },
    }
  },
  outputs: {
    records: {
      type: 'array',
      description:
        'Assets (asset_id, name, type, serial_no, asset_no, service_level, workspace_id, custom_fields, ...) or devices (device_id, name, type, serial_no, uuid, ...), as Freshservice returns them',
      items: { type: 'json' },
    },
    total: { type: 'number', description: 'Number of records', nullable: true },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
