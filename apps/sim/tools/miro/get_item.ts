import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetItemTool: ToolConfig<MiroItemParams, MiroItemResponse> = {
  id: 'miro_get_item',
  name: 'Miro Get Item',
  description: 'Read any item on a board: its type, content, position, size, and parent frame.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_ITEM_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'items', ['itemId', params.itemId])),
    ...MIRO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The item', properties: MIRO_ITEM_PROPERTIES },
  },
}
