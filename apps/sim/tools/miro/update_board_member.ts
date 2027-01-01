import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardMemberResponse, MiroUpdateBoardMemberParams } from '@/tools/miro/types'
import {
  mapMiroBoardMember,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_MEMBER_PROPERTIES,
  MIRO_MEMBER_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateBoardMemberTool: ToolConfig<
  MiroUpdateBoardMemberParams,
  MiroBoardMemberResponse
> = {
  id: 'miro_update_board_member',
  name: 'Miro Update Board Member',
  description: 'Change a board member’s role.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_MEMBER_ID_PARAM,
    role: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New role: viewer, commenter, editor, coowner, or owner',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'members', ['memberId', params.memberId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: (params) => {
      const role = miroText(params.role)
      if (!role) throw new Error('Role is required')
      return { role }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { member: mapMiroBoardMember(await response.json()) },
  }),
  outputs: {
    member: {
      type: 'json',
      description: 'The updated board member',
      properties: MIRO_BOARD_MEMBER_PROPERTIES,
    },
  },
}
