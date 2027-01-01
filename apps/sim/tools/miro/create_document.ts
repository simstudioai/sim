import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroCreateUrlItemParams, MiroItemResponse } from '@/tools/miro/types'
import {
  mapMiroItem,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_ITEM_PROPERTIES,
  MIRO_OAUTH,
  MIRO_PARENT_PARAM,
  MIRO_POSITION_PARAMS,
  miroBoardPath,
  miroHeaders,
  miroPlacement,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateDocumentTool: ToolConfig<MiroCreateUrlItemParams, MiroItemResponse> = {
  id: 'miro_create_document',
  name: 'Miro Create Document',
  description: 'Add a document, such as a PDF, to a board from a public URL.',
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
      description: 'Public URL of the document',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title of the document',
    },
    ...MIRO_POSITION_PARAMS,
    ...MIRO_PARENT_PARAM,
  },
  request: {
    url: (params) => miroUrl(miroBoardPath(params.boardId, 'documents')),
    method: 'POST',
    headers: miroHeaders,
    body: (params) => {
      const url = miroText(params.url)
      if (!url) throw new Error('Document URL is required')
      return {
        data: { url, title: miroText(params.title) },
        ...miroPlacement(params, []),
      }
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { item: mapMiroItem(await response.json()) },
  }),
  outputs: {
    item: { type: 'json', description: 'The created document', properties: MIRO_ITEM_PROPERTIES },
  },
}
