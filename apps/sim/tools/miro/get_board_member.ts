import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardMemberParams, MiroBoardMemberResponse } from '@/tools/miro/types'
import {
  mapMiroBoardMember,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_MEMBER_PROPERTIES,
  MIRO_MEMBER_ID_PARAM,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetBoardMemberTool: ToolConfig<MiroBoardMemberParams, MiroBoardMemberResponse> = {
  id: 'miro_get_board_member',
  name: 'Miro Get Board Member',
  description: 'Read one board member’s name and role.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_MEMBER_ID_PARAM },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'members', ['memberId', params.memberId])),
    ...MIRO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { member: mapMiroBoardMember(await response.json()) },
  }),
  outputs: {
    member: {
      type: 'json',
      description: 'The board member',
      properties: MIRO_BOARD_MEMBER_PROPERTIES,
    },
  },
}
