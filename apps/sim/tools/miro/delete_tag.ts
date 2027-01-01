import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroDeleteResponse, MiroTagParams } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_OAUTH,
  MIRO_TAG_ID_PARAM,
  miroBoardPath,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroDeleteTagTool: ToolConfig<MiroTagParams, MiroDeleteResponse> = {
  id: 'miro_delete_tag',
  name: 'Miro Delete Tag',
  description: 'Delete a tag from a board and from every item it is attached to.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_TAG_ID_PARAM },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'tags', ['tagId', params.tagId])),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'True when the tag was deleted' },
  },
}
