import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroCreateEmbedParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_FIXED_RATIO_PLACEMENT_PARAMS,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroPlacement,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateEmbedTool: ToolConfig<MiroCreateEmbedParams, MiroItemResponse> = {
  id: 'miro_create_embed',
  name: 'Miro Create Embed',
  description:
    'Embed web content, such as a YouTube video or another oEmbed-supported page, on a board from its URL.',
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
      description: 'HTTP or HTTPS URL of the content to embed',
    },
    mode: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'inline to show the content on the board, or modal to open it in a popup',
    },
    previewUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'URL of an image to use as the embed’s preview',
    },
    ...MIRO_FIXED_RATIO_PLACEMENT_PARAMS,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'embeds')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      const url = miroText(params.url)
      if (!url) throw new Error('Embed URL is required')
      return {
        data: { url, mode: miroText(params.mode), previewUrl: miroText(params.previewUrl) },
        ...miroPlacement(params, ['width', 'height'], { fixedRatio: true }),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created embed', properties: MIRO_ITEM_PROPERTIES },
  },
}
