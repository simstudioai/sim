import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_NOTE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRecordNotesParams,
  FreshserviceNotesPageResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshservicePage,
  freshserviceRecordPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRecordNotesTool: ToolConfig<
  FreshserviceListRecordNotesParams,
  FreshserviceNotesPageResponse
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
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceRecordPath(params)}/notes`,
        freshservicePage(params)
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        notes: toArray(data.notes).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_NOTE_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    notes: {
      type: 'array',
      description: 'Notes',
      items: { type: 'object', properties: FRESHSERVICE_NOTE_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
