import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateItemPositionParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_PARENT_PARAM,
  MIRO_POSITION_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroParent,
  miroPosition,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateItemPositionTool: ToolConfig<
  MiroUpdateItemPositionParams,
  MiroItemResponse
> = {
  id: 'miro_update_item_position',
  name: 'Miro Move Item',
  description: 'Move any item on a board to new coordinates, or into a frame.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_POSITION_PARAMS,
    ...MIRO_PARENT_PARAM,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'items', ['itemId', params.itemId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: (params) => {
      const position = miroPosition(params)
      const parent = miroParent(params)
      if (!position && !parent) throw new Error('Provide X and Y, a parent frame, or both')
      return { position, parent }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The moved item', properties: MIRO_ITEM_PROPERTIES },
  },
}
