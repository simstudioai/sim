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

export const miroAttachTagTool: ToolConfig<MiroItemTagParams, MiroItemTagResponse> = {
  id: 'miro_attach_tag',
  name: 'Miro Attach Tag',
  description:
    'Attach a tag to a sticky note or card. An item holds up to 8 tags; open boards show the change after a refresh.',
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
    method: 'POST',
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
    itemId: { type: 'string', description: 'ID of the tagged item' },
    tagId: { type: 'string', description: 'ID of the attached tag' },
  },
}
