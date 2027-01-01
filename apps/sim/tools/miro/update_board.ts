import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardResponse, MiroUpdateBoardParams } from '@/tools/miro/types'
import {
  mapMiroBoard,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_POLICY_PARAMS,
  MIRO_BOARD_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroBoardPolicy,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateBoardTool: ToolConfig<MiroUpdateBoardParams, MiroBoardResponse> = {
  id: 'miro_update_board',
  name: 'Miro Update Board',
  description:
    'Rename a board, change its description or sharing policy, or move it to another team or space.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New board name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New board description',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team to move the board to',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Space (formerly project) to move the board to',
    },
    ...MIRO_BOARD_POLICY_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId)),
    method: 'PATCH',
    headers: miroHeaders,
    body: (params) => ({
      name: miroText(params.name),
      description: miroText(params.description),
      teamId: miroText(params.teamId),
      projectId: miroText(params.projectId),
      policy: miroBoardPolicy(params),
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { board: mapMiroBoard(await response.json()) },
  }),
  outputs: {
    board: { type: 'json', description: 'The updated board', properties: MIRO_BOARD_PROPERTIES },
  },
}
