import { recordIdParam } from '@/tools/freshsales/params'
import type { FreshsalesDeletedResponse, FreshsalesNoteIdParams } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesId,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import type { ToolConfig } from '@/tools/types'

export const freshsalesDeleteNoteTool: ToolConfig<
  FreshsalesNoteIdParams,
  FreshsalesDeletedResponse
> = {
  id: 'freshsales_delete_note',
  name: 'Freshsales Delete Note',
  description: 'Delete a note.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    noteId: recordIdParam('ID of the note to delete'),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) =>
      freshsalesUrl(params.domain, `/notes/${freshsalesId(params.noteId, 'noteId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, id: freshsalesId(params?.noteId, 'noteId') },
  }),
  outputs: {
    deleted: { type: 'boolean', description: 'True once Freshsales deleted the note' },
    id: { type: 'string', description: 'ID of the deleted note' },
  },
}
