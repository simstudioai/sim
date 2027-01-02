import { toRecord } from '@sim/utils/object'
import { FRESHSALES_NOTE_PROPERTIES } from '@/tools/freshsales/outputs'
import {
  FRESHSALES_NOTE_PARAMS,
  freshsalesNoteBody,
  recordIdParam,
} from '@/tools/freshsales/params'
import type { FreshsalesNoteResponse, FreshsalesUpdateNoteParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireChanges } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesUpdateNoteTool: ToolConfig<
  FreshsalesUpdateNoteParams,
  FreshsalesNoteResponse
> = {
  id: 'freshsales_update_note',
  name: 'Freshsales Update Note',
  description: 'Update the text of a note, or move it to another record.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    noteId: recordIdParam('ID of the note to update'),
    ...FRESHSALES_NOTE_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/notes/${freshsalesId(params.noteId, 'noteId')}`),
    method: 'PUT',
    body: (params) => ({ note: requireChanges(freshsalesNoteBody(params)) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { note: mapFreshworksFields(data.note, FRESHSALES_NOTE_PROPERTIES) },
    }
  },
  outputs: {
    note: {
      type: 'object',
      description: 'The updated note',
      properties: FRESHSALES_NOTE_PROPERTIES,
    },
  },
}
