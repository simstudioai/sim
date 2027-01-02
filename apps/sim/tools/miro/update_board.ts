import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroUpdateBoardParams, MiroUpdateBoardResponse } from '@/tools/miro/types'
import {
  mapMiroBoard,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_POLICY_PARAMS,
  MIRO_BOARD_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroBoardPolicy,
  miroCompact,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateBoardTool: ToolConfig<MiroUpdateBoardParams, MiroUpdateBoardResponse> = {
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
    body: (params) => {
      const body = miroCompact({
        name: miroText(params.name),
        description: miroText(params.description),
        teamId: miroText(params.teamId),
        projectId: miroText(params.projectId),
        policy: miroBoardPolicy(params),
      })
      if (!body) throw new Error('Provide at least one board field to change')
      return body
    },
  },
  transformResponse: async (response) => {
    if (response.status === 202) {
      return { success: true, output: { board: null, queued: true } }
    }
    return { success: true, output: { board: mapMiroBoard(await response.json()), queued: false } }
  },
  outputs: {
    board: {
      type: 'json',
      description: 'The updated board; null when Miro queued the update',
      properties: MIRO_BOARD_PROPERTIES,
      nullable: true,
    },
    queued: {
      type: 'boolean',
      description: 'Whether Miro accepted the update to apply later (HTTP 202, no board returned)',
    },
  },
}
