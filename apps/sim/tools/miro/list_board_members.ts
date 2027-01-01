import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListBoardMembersParams, MiroListBoardMembersResponse } from '@/tools/miro/types'
import {
  mapMiroBoardMember,
  mapMiroOffsetPage,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_BOARD_MEMBER_PROPERTIES,
  MIRO_OAUTH,
  MIRO_OFFSET_PAGE_OUTPUTS,
  MIRO_READ,
  miroBoardPath,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListBoardMembersTool: ToolConfig<
  MiroListBoardMembersParams,
  MiroListBoardMembersResponse
> = {
  id: 'miro_list_board_members',
  name: 'Miro List Board Members',
  description:
    'List the members of a board and their roles. Returns one page; use offset for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Members per page, 1 to 50 (Miro default: 20)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zero-based index of the first member to return',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'members'), {
        limit: miroWholeNumber(params.limit, 'Limit', 1, 50),
        offset: miroWholeNumber(params.offset, 'Offset', 0),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { members: toArray(data.data).map(mapMiroBoardMember), ...mapMiroOffsetPage(data) },
    }
  },
  outputs: {
    members: {
      type: 'array',
      description: 'Board members in this page',
      items: { type: 'json', properties: MIRO_BOARD_MEMBER_PROPERTIES },
    },
    ...MIRO_OFFSET_PAGE_OUTPUTS,
  },
}
