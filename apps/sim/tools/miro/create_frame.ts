import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroFrameParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_FRAME_PARAMS,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroFrameBody,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateFrameTool: ToolConfig<MiroFrameParams, MiroItemResponse> = {
  id: 'miro_create_frame',
  name: 'Miro Create Frame',
  description: 'Add a frame to a board to group items, with a title, color, position, and size.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_FRAME_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'frames')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      const body = miroFrameBody(params)
      return { ...body, data: body.data ?? {} }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created frame', properties: MIRO_ITEM_PROPERTIES },
  },
}
