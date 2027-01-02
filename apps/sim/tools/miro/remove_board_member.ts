import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroBoardMemberParams, MiroDeleteResponse } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_MEMBER_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroRemoveBoardMemberTool: ToolConfig<MiroBoardMemberParams, MiroDeleteResponse> = {
  id: 'miro_remove_board_member',
  name: 'Miro Remove Board Member',
  description: 'Remove a member from a board.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_MEMBER_ID_PARAM },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'members', ['memberId', params.memberId])),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'True when the member was removed' },
  },
}
