import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_NOTE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRecordNotesParams,
  FreshserviceNotesResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceRecordPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRecordNotesTool: ToolConfig<
  FreshserviceListRecordNotesParams,
  FreshserviceNotesResponse
> = {
  id: 'freshservice_list_record_notes',
  name: 'Freshservice List Record Notes',
  description: 'List the notes on a problem, change or release.',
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
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the record',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, `${freshserviceRecordPath(params)}/notes`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        notes: toArray(data.notes).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_NOTE_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    notes: {
      type: 'array',
      description: 'Notes',
      items: { type: 'object', properties: FRESHSERVICE_NOTE_PROPERTIES },
    },
  },
}
