import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListItemsByTagParams, MiroListItemsByTagResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  mapMiroOffsetPage,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_OFFSET_PAGE_OUTPUTS,
  MIRO_READ,
  MIRO_TAG_ID_PARAM,
  miroBoardPath,
  miroText,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListItemsByTagTool: ToolConfig<
  MiroListItemsByTagParams,
  MiroListItemsByTagResponse
> = {
  id: 'miro_list_items_by_tag',
  name: 'Miro List Items by Tag',
  description:
    'List the items on a board that carry a tag. Returns one page; use offset for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_TAG_ID_PARAM,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Items per page, 1 to 50 (Miro default: 20)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Zero-based index of the first item to return',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'items'), {
        tag_id: miroText(params.tagId),
        limit: miroWholeNumber(params.limit, 'Limit', 1, 50),
        offset: miroWholeNumber(params.offset, 'Offset', 0),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { items: toArray(data.data).map(mapMiroItem), ...mapMiroOffsetPage(data) },
    }
  },
  outputs: {
    items: {
      type: 'array',
      description: 'Tagged items in this page',
      items: { type: 'json', properties: MIRO_ITEM_PROPERTIES },
    },
    ...MIRO_OFFSET_PAGE_OUTPUTS,
  },
}
