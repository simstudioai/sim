import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateCardParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CARD_PARAMS,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroCardBody,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateCardTool: ToolConfig<MiroUpdateCardParams, MiroItemResponse> = {
  id: 'miro_update_card',
  name: 'Miro Update Card',
  description:
    'Change a card’s title, description, due date, assignee, color, position, size, or frame.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_CARD_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'cards', ['itemId', params.itemId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: miroCardBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The updated card', properties: MIRO_ITEM_PROPERTIES },
  },
}
