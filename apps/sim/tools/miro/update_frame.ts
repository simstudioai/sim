import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroUpdateFrameParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_FRAME_PARAMS,
  MIRO_ITEM_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroFrameBody,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateFrameTool: ToolConfig<MiroUpdateFrameParams, MiroItemResponse> = {
  id: 'miro_update_frame',
  name: 'Miro Update Frame',
  description: 'Change a frame’s title, color, position, or size.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_FRAME_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'frames', ['itemId', params.itemId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: miroFrameBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The updated frame', properties: MIRO_ITEM_PROPERTIES },
  },
}
