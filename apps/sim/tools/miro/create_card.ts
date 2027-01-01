import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroCardParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CARD_PARAMS,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroCardBody,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateCardTool: ToolConfig<MiroCardParams, MiroItemResponse> = {
  id: 'miro_create_card',
  name: 'Miro Create Card',
  description: 'Add a card to a board with a title, description, due date, and assignee.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_CARD_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'cards')),
    method: 'POST',
    headers: miroHeaders,
    body: miroCardBody,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created card', properties: MIRO_ITEM_PROPERTIES },
  },
}
