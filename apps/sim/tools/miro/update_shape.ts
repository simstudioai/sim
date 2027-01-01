import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateShapeParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_SHAPE_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroShapeBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateShapeTool: ToolConfig<MiroUpdateShapeParams, MiroItemResponse> = {
  id: 'miro_update_shape',
  name: 'Miro Update Shape',
  description: 'Change a shape’s type, text, colors, border, font, position, size, or frame.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_SHAPE_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'shapes', ['itemId', params.itemId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: miroShapeBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The updated shape', properties: MIRO_ITEM_PROPERTIES },
  },
}
