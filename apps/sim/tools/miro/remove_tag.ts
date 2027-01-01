import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemTagParams, MiroItemTagResponse } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_OAUTH,
  MIRO_TAG_ID_PARAM,
  miroBoardPath,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroRemoveTagTool: ToolConfig<MiroItemTagParams, MiroItemTagResponse> = {
  id: 'miro_remove_tag',
  name: 'Miro Remove Tag',
  description:
    'Remove a tag from an item. The tag stays on the board; open boards show the change after a refresh.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_ITEM_ID_PARAM,
    ...MIRO_TAG_ID_PARAM,
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'items', ['itemId', params.itemId]), {
        tag_id: miroText(params.tagId),
      }),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      itemId: String(params?.itemId ?? '').trim(),
      tagId: String(params?.tagId ?? '').trim(),
    },
  }),
  outputs: {
    itemId: { type: 'string', description: 'ID of the item' },
    tagId: { type: 'string', description: 'ID of the removed tag' },
  },
}
