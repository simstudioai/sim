import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardParams, MiroDeleteResponse } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroDeleteBoardTool: ToolConfig<MiroBoardParams, MiroDeleteResponse> = {
  id: 'miro_delete_board',
  name: 'Miro Delete Board',
  description:
    'Delete a board. On paid plans it moves to Trash and can be restored in Miro within 90 days.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId)),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'True when the board was deleted' },
  },
}
