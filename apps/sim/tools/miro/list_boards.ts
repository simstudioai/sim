import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListBoardsParams, MiroListBoardsResponse } from '@/tools/miro/types'
import {
  mapMiroBoard,
  mapMiroOffsetPage,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_PROPERTIES,
  MIRO_OAUTH,
  MIRO_OFFSET_PAGE_OUTPUTS,
  MIRO_READ,
  miroText,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListBoardsTool: ToolConfig<MiroListBoardsParams, MiroListBoardsResponse> = {
  id: 'miro_list_boards',
  name: 'Miro List Boards',
  description:
    'List boards the token can access, filtered by team, space, owner, or a search query. Returns one page; use offset for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only boards in this team. When set, Search and Owner are ignored.',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only boards in this space (formerly project). When set, Search and Owner are ignored.',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only boards whose name or description contains this text (up to 500 characters)',
    },
    owner: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only boards owned by this user ID (a numeric ID, not a name)',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort order when listing by team or space: default, last_modified, last_opened, last_created, or alphabetically',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Boards per page, 1 to 50 (Miro default: 20)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zero-based index of the first board to return',
    },
  },
  request: {
    url: (params) =>
      miroUrl('/v2/boards', {
        team_id: miroText(params.teamId),
        project_id: miroText(params.projectId),
        query: miroText(params.query),
        owner: miroText(params.owner),
        sort: miroText(params.sort),
        limit: miroWholeNumber(params.limit, 'Limit', 1, 50),
        offset: miroWholeNumber(params.offset, 'Offset', 0),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { boards: toArray(data.data).map(mapMiroBoard), ...mapMiroOffsetPage(data) },
    }
  },
  outputs: {
    boards: {
      type: 'array',
      description: 'Boards in this page',
      items: { type: 'json', properties: MIRO_BOARD_PROPERTIES },
    },
    ...MIRO_OFFSET_PAGE_OUTPUTS,
  },
}
