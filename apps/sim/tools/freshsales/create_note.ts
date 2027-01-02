import { toRecord } from '@sim/utils/object'
import { FRESHSALES_NOTE_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_NOTE_PARAMS, freshsalesNoteBody } from '@/tools/freshsales/params'
import type { FreshsalesCreateNoteParams, FreshsalesNoteResponse } from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields, requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateNoteTool: ToolConfig<
  FreshsalesCreateNoteParams,
  FreshsalesNoteResponse
> = {
  id: 'freshsales_create_note',
  name: 'Freshsales Create Note',
  description: 'Add a note to a contact, account or deal.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...requireParams(FRESHSALES_NOTE_PARAMS, ['description', 'targetableType', 'targetableId']),
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/notes'),
    method: 'POST',
    body: (params) => ({ note: freshsalesNoteBody(params) }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { note: mapFreshworksFields(data.note, FRESHSALES_NOTE_PROPERTIES) },
    }
  },
  outputs: {
    note: { type: 'object', description: 'The new note', properties: FRESHSALES_NOTE_PROPERTIES },
  },
}
