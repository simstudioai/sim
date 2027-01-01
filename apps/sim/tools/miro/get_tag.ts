import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroTagParams, MiroTagResponse } from '@/tools/miro/types'
import {
  mapMiroTag,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  MIRO_READ,
  MIRO_TAG_ID_PARAM,
  MIRO_TAG_PROPERTIES,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetTagTool: ToolConfig<MiroTagParams, MiroTagResponse> = {
  id: 'miro_get_tag',
  name: 'Miro Get Tag',
  description: 'Read a tag’s text and color.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_TAG_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'tags', ['tagId', params.tagId])),
    ...MIRO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { tag: mapMiroTag(await response.json()) },
  }),
  outputs: {
    tag: { type: 'json', description: 'The tag', properties: MIRO_TAG_PROPERTIES },
  },
}
