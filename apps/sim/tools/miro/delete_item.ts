import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroDeleteResponse, MiroItemParams } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroDeleteItemTool: ToolConfig<MiroItemParams, MiroDeleteResponse> = {
  id: 'miro_delete_item',
  name: 'Miro Delete Item',
  description: 'Delete any item from a board, such as a sticky note, card, shape, frame, or image.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_ITEM_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'items', ['itemId', params.itemId])),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'True when the item was deleted' },
  },
}
