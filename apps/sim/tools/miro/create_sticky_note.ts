import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroStickyNoteParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_STICKY_NOTE_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroStickyNoteBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateStickyNoteTool: ToolConfig<MiroStickyNoteParams, MiroItemResponse> = {
  id: 'miro_create_sticky_note',
  name: 'Miro Create Sticky Note',
  description: 'Add a sticky note to a board with text, a color, and a position.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_STICKY_NOTE_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'sticky_notes')),
    method: 'POST',
    headers: miroHeaders,
    body: miroStickyNoteBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: {
      type: 'json',
      description: 'The created sticky note',
      properties: MIRO_ITEM_PROPERTIES,
    },
  },
}
