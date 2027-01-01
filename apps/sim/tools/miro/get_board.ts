import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardParams, MiroBoardResponse } from '@/tools/miro/types'
import {
  mapMiroBoard,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_PROPERTIES,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetBoardTool: ToolConfig<MiroBoardParams, MiroBoardResponse> = {
  id: 'miro_get_board',
  name: 'Miro Get Board',
  description: 'Read a board’s name, description, owner, team, sharing policy, and link.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId)),
    ...MIRO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { board: mapMiroBoard(await response.json()) },
  }),
  outputs: {
    board: { type: 'json', description: 'The board', properties: MIRO_BOARD_PROPERTIES },
  },
}
