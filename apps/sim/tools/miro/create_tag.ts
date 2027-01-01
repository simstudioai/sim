import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroCreateTagParams, MiroTagResponse } from '@/tools/miro/types'
import {
  mapMiroTag,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  MIRO_TAG_COLOR_PARAM,
  MIRO_TAG_PROPERTIES,
  miroBoardPath,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateTagTool: ToolConfig<MiroCreateTagParams, MiroTagResponse> = {
  id: 'miro_create_tag',
  name: 'Miro Create Tag',
  description:
    'Create a tag on a board. Tag text is case-sensitive and must be unique on the board.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Tag text, unique on the board',
    },
    ...MIRO_TAG_COLOR_PARAM,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'tags')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      const title = miroText(params.title)
      if (!title) throw new Error('Tag text is required')
      return { title, fillColor: miroText(params.fillColor) }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { tag: mapMiroTag(await response.json()) },
  }),
  outputs: {
    tag: { type: 'json', description: 'The created tag', properties: MIRO_TAG_PROPERTIES },
  },
}
