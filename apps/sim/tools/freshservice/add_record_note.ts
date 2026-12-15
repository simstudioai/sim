import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_NOTE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAddRecordNoteParams,
  FreshserviceNoteResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceList,
  freshserviceRecordPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceAddRecordNoteTool: ToolConfig<
  FreshserviceAddRecordNoteParams,
  FreshserviceNoteResponse
> = {
  id: 'freshservice_add_record_note',
  name: 'Freshservice Add Record Note',
  description: 'Add a note to a problem, change or release.',
  version: '1.0.0',
  effect: 'write',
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
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Note as HTML',
    },
    notifyEmails: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses to notify',
    },
    private: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Changes only: whether only agents can see the note',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) => freshserviceUrl(params.domain, `${freshserviceRecordPath(params)}/notes`),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        body: params.body,
        notify_emails: freshserviceList(params.notifyEmails, 'notifyEmails'),
        private: params.recordType === 'change' ? params.private : undefined,
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { note: mapFreshservice(data.note, FRESHSERVICE_NOTE_PROPERTIES) },
    }
  },
  outputs: {
    note: { type: 'object', description: 'The note', properties: FRESHSERVICE_NOTE_PROPERTIES },
  },
}
