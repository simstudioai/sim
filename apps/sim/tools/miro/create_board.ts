import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardResponse, MiroCreateBoardParams } from '@/tools/miro/types'
import {
  mapMiroBoard,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_POLICY_PARAMS,
  MIRO_BOARD_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPolicy,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateBoardTool: ToolConfig<MiroCreateBoardParams, MiroBoardResponse> = {
  id: 'miro_create_board',
  name: 'Miro Create Board',
  description: 'Create a board with a name, description, team or space, and sharing policy.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Board name (Miro default: Untitled)',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Board description',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team to create the board in',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Space (formerly project) to add the board to',
    },
    ...MIRO_BOARD_POLICY_PARAMS,
  },
  request: {
    url: () => miroUrl('/v2/boards'),
    method: 'POST',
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
    board: { type: 'json', description: 'The created board', properties: MIRO_BOARD_PROPERTIES },
  },
}
