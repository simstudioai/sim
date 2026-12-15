import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RECORD_FIELD_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceFieldsResponse,
  FreshserviceListRecordFieldsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNumber,
  freshserviceRecordKind,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRecordFieldsTool: ToolConfig<
  FreshserviceListRecordFieldsParams,
  FreshserviceFieldsResponse
> = {
  id: 'freshservice_list_record_fields',
  name: 'Freshservice List Record Fields',
  description:
    'List the fields of problems, changes or releases, with the names and allowed values of custom fields.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Record type: problem, change or release',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; global fields and the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/${freshserviceRecordKind(params.recordType)}_form_fields`, {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(data[`${freshserviceRecordKind(params?.recordType)}_fields`]).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_RECORD_FIELD_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    fields: {
      type: 'array',
      description: 'Fields',
      items: { type: 'object', properties: FRESHSERVICE_RECORD_FIELD_PROPERTIES },
    },
  },
}
