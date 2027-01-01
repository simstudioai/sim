import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateTextParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_TEXT_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroTextBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateTextTool: ToolConfig<MiroUpdateTextParams, MiroItemResponse> = {
  id: 'miro_update_text',
  name: 'Miro Update Text',
  description: 'Change a text item’s content, font, colors, alignment, position, width, or frame.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_TEXT_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'texts', ['itemId', params.itemId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: miroTextBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The updated text item', properties: MIRO_ITEM_PROPERTIES },
  },
}
