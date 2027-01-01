import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_FOLDER_PROPERTIES, mapFigmaFolder } from '@/tools/figma/outputs'
import type { FigmaFolderParams, FigmaListFoldersResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListSubfoldersTool: ToolConfig<FigmaFolderParams, FigmaListFoldersResponse> = {
  id: 'figma_list_subfolders',
  name: 'Figma List Subfolders',
  description: 'List the folders directly inside a Figma folder that the token can see.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder ID, from List Team Folders or List Subfolders',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v2/folders/${safeUrlPathSegment(params.folderId, 'folderId')}/folders`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        name: toStringOrNull(data.name),
        folders: toArray(data.folders).map(mapFigmaFolder),
      },
    }
  },
  outputs: {
    name: { type: 'string', description: 'Name of the parent folder' },
    folders: {
      type: 'array',
      description: 'Folders directly inside it',
      items: { type: 'object', properties: FIGMA_FOLDER_PROPERTIES },
    },
  },
}
