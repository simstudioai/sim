import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroTagResponse, MiroUpdateTagParams } from '@/tools/miro/types'
import {
  mapMiroTag,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  MIRO_TAG_COLOR_PARAM,
  MIRO_TAG_ID_PARAM,
  MIRO_TAG_PROPERTIES,
  miroBoardPath,
  miroCompact,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateTagTool: ToolConfig<MiroUpdateTagParams, MiroTagResponse> = {
  id: 'miro_update_tag',
  name: 'Miro Update Tag',
  description:
    'Rename a tag or change its color. Miro does not show the change on open boards until they are refreshed.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    ...MIRO_TAG_ID_PARAM,
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New tag text, unique on the board',
    },
    ...MIRO_TAG_COLOR_PARAM,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'tags', ['tagId', params.tagId])),
    method: 'PATCH',
    headers: miroHeaders,
    body: (params) => {
      const body = miroCompact({
        title: miroText(params.title),
        fillColor: miroText(params.fillColor),
      })
      if (!body) throw new Error('Provide new tag text, a color, or both')
      return body
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { tag: mapMiroTag(await response.json()) },
  }),
  outputs: {
    tag: { type: 'json', description: 'The updated tag', properties: MIRO_TAG_PROPERTIES },
  },
}
