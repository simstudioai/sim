import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroShapeParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_SHAPE_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroShapeBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateShapeTool: ToolConfig<MiroShapeParams, MiroItemResponse> = {
  id: 'miro_create_shape',
  name: 'Miro Create Shape',
  description:
    'Add a shape, such as a rectangle, circle, or flowchart shape, to a board with text and styling.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_SHAPE_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'shapes')),
    method: 'POST',
    headers: miroHeaders,
    body: miroShapeBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created shape', properties: MIRO_ITEM_PROPERTIES },
  },
}
