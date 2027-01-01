import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroItemParams, MiroListItemTagsResponse } from '@/tools/miro/types'
import {
  mapMiroTag,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_ID_PARAM,
  MIRO_OAUTH,
  MIRO_READ,
  MIRO_TAG_PROPERTIES,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListItemTagsTool: ToolConfig<MiroItemParams, MiroListItemTagsResponse> = {
  id: 'miro_list_item_tags',
  name: 'Miro List Item Tags',
  description: 'List the tags attached to an item.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_ITEM_ID_PARAM },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'items', ['itemId', params.itemId], 'tags')),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return { success: true, output: { tags: toArray(data.tags).map(mapMiroTag) } }
  },
  outputs: {
    tags: {
      type: 'array',
      description: 'Tags on the item',
      items: { type: 'json', properties: MIRO_TAG_PROPERTIES },
    },
  },
}
