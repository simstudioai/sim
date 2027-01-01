import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListItemsParams, MiroListItemsResponse } from '@/tools/miro/types'
import {
  mapMiroCursorPage,
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CURSOR_PAGE_OUTPUTS,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroText,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListItemsTool: ToolConfig<MiroListItemsParams, MiroListItemsResponse> = {
  id: 'miro_list_items',
  name: 'Miro List Items',
  description:
    'List items on a board, optionally only one type or only the items inside a frame. Returns one page; pass the returned cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    type: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only items of this type: text, shape, sticky_note, image, document, card, app_card, preview, frame, embed, doc_format, or data_table_format',
    },
    parentItemId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only items inside this frame',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Items per page, 10 to 50 (Miro default: 10)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor from the previous page',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'items'), {
        type: miroText(params.type),
        parent_item_id: miroText(params.parentItemId),
        limit: miroWholeNumber(params.limit, 'Limit', 10, 50),
        cursor: miroText(params.cursor),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { items: toArray(data.data).map(mapMiroItem), ...mapMiroCursorPage(data) },
    }
  },
  outputs: {
    items: {
      type: 'array',
      description: 'Items in this page',
      items: { type: 'json', properties: MIRO_ITEM_PROPERTIES },
    },
    ...MIRO_CURSOR_PAGE_OUTPUTS,
  },
}
