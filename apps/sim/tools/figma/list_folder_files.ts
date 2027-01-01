import { toBooleanFromInput, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_FOLDER_FILE_PROPERTIES, mapFigmaFolderFile } from '@/tools/figma/outputs'
import type { FigmaListFolderFilesParams, FigmaListFolderFilesResponse } from '@/tools/figma/types'
import { FIGMA_AUTH_PARAMS, FIGMA_OAUTH, FIGMA_READ, figmaUrl } from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaListFolderFilesTool: ToolConfig<
  FigmaListFolderFilesParams,
  FigmaListFolderFilesResponse
> = {
  id: 'figma_list_folder_files',
  name: 'Figma List Folder Files',
  description: 'List the files directly inside a Figma folder (formerly project).',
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
    branchData: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include the branches of each file',
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v2/folders/${safeUrlPathSegment(params.folderId, 'folderId')}/files`, {
        branch_data: toBooleanFromInput(params.branchData),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        name: toStringOrNull(data.name),
        files: toArray(data.files).map(mapFigmaFolderFile),
      },
    }
  },
  outputs: {
    name: { type: 'string', description: 'Folder name' },
    files: {
      type: 'array',
      description: 'Files in the folder',
      items: { type: 'object', properties: FIGMA_FOLDER_FILE_PROPERTIES },
    },
  },
}
