import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateStickyNoteParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_STICKY_NOTE_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroStickyNoteBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateStickyNoteTool: ToolConfig<MiroUpdateStickyNoteParams, MiroItemResponse> = {
  id: 'miro_update_sticky_note',
  name: 'Miro Update Sticky Note',
  description: 'Change a sticky note’s text, shape, color, alignment, position, size, or frame.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_STICKY_NOTE_PARAMS,
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'sticky_notes', ['itemId', params.itemId])),
    method: 'PATCH',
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
      description: 'The updated sticky note',
      properties: MIRO_ITEM_PROPERTIES,
    },
  },
}
