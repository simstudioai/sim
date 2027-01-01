import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardResponse, MiroCopyBoardParams } from '@/tools/miro/types'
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

export const miroCopyBoardTool: ToolConfig<MiroCopyBoardParams, MiroBoardResponse> = {
  id: 'miro_copy_board',
  name: 'Miro Copy Board',
  description:
    'Copy a board, such as a template, into a new board, optionally with a new name, description, team, and sharing policy.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    copyFrom: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the board to copy',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name of the new board',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description of the new board',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team to create the copy in',
    },
    ...MIRO_BOARD_POLICY_PARAMS,
  },
  request: {
    url: (params) => {
      const copyFrom = miroText(params.copyFrom)
      if (!copyFrom) throw new Error('Board to copy is required')
      return miroUrl('/v2/boards', { copy_from: copyFrom })
    },
    method: 'PUT',
    headers: miroHeaders,
    body: (params) => ({
      name: miroText(params.name),
      description: miroText(params.description),
      teamId: miroText(params.teamId),
      policy: miroBoardPolicy(params),
    }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { board: mapMiroBoard(await response.json()) },
  }),
  outputs: {
    board: { type: 'json', description: 'The new board', properties: MIRO_BOARD_PROPERTIES },
  },
}
