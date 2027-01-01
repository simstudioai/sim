import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemResponse, MiroTextParams } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_TEXT_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroText,
  miroTextBody,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateTextTool: ToolConfig<MiroTextParams, MiroItemResponse> = {
  id: 'miro_create_text',
  name: 'Miro Create Text',
  description: 'Add free text to a board with a font, color, and position.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_TEXT_PARAMS,
    content: { ...MIRO_TEXT_PARAMS.content, required: true },
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'texts')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      if (!miroText(params.content)) throw new Error('Text content is required')
      return miroTextBody(params)
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created text item', properties: MIRO_ITEM_PROPERTIES },
  },
}
