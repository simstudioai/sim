import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroCreateUrlItemParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_FIXED_RATIO_PLACEMENT_PARAMS,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_ROTATION_PARAM,
  miroBoardPath,
  miroHeaders,
  miroPlacement,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateImageTool: ToolConfig<MiroCreateUrlItemParams, MiroItemResponse> = {
  id: 'miro_create_image',
  name: 'Miro Create Image',
  description: 'Add an image to a board from a public image URL.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Public URL of the image',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title of the image',
    },
    ...MIRO_FIXED_RATIO_PLACEMENT_PARAMS,
    ...MIRO_ROTATION_PARAM,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'images')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      const url = miroText(params.url)
      if (!url) throw new Error('Image URL is required')
      return {
        data: { url, title: miroText(params.title) },
        ...miroPlacement(params, ['width', 'height', 'rotation'], { fixedRatio: true }),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created image', properties: MIRO_ITEM_PROPERTIES },
  },
}
