import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListTagsParams, MiroListTagsResponse } from '@/tools/miro/types'
import {
  mapMiroOffsetPage,
  mapMiroTag,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  MIRO_OFFSET_PAGE_OUTPUTS,
  MIRO_READ,
  MIRO_TAG_PROPERTIES,
  miroBoardPath,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListTagsTool: ToolConfig<MiroListTagsParams, MiroListTagsResponse> = {
  id: 'miro_list_tags',
  name: 'Miro List Tags',
  description: 'List the tags defined on a board. Returns one page; use offset for the next.',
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
      description: 'Tags per page, 1 to 50 (Miro default: 20)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zero-based index of the first tag to return',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'tags'), {
        limit: miroWholeNumber(params.limit, 'Limit', 1, 50),
        offset: miroWholeNumber(params.offset, 'Offset', 0),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { tags: toArray(data.data).map(mapMiroTag), ...mapMiroOffsetPage(data) },
    }
  },
  outputs: {
    tags: {
      type: 'array',
      description: 'Tags in this page',
      items: { type: 'json', properties: MIRO_TAG_PROPERTIES },
    },
    ...MIRO_OFFSET_PAGE_OUTPUTS,
  },
}
