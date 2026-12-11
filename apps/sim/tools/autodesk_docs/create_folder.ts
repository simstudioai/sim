import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsCreateFolderParams,
  AutodeskDocsCreateFolderResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  extensionTypes,
  FOLDER_KIND_PARAM,
  FOLDER_OUTPUT_PROPERTIES,
  JSON_API_VERSION,
  mapFolder,
  PROJECT_ID_PARAM,
  parseFolderKind,
  projectPath,
  RESERVED_NAME_CHARACTERS,
  requireUrn,
  resourceOf,
  validDataManagementName,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsCreateFolderTool: ToolConfig<
  AutodeskDocsCreateFolderParams,
  AutodeskDocsCreateFolderResponse
> = {
  id: 'autodesk_docs_create_folder',
  name: 'Autodesk Docs Create Folder',
  description:
    'Create a folder inside another folder of an Autodesk project. In ACC and BIM 360, create it under Project Files or below; folders nest at most 25 levels.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    parentFolderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the folder to create the new folder in',
    },
    folderName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: `Name of the new folder, 1 to 255 characters, without ${RESERVED_NAME_CHARACTERS}`,
    },
    folderKind: FOLDER_KIND_PARAM,
  },
  request: {
    url: (params) => dataManagementUrl(`${projectPath(params.projectId)}/folders`),
    method: 'POST',
    headers: (params) => dataManagementHeaders(params, { json: true }),
    body: (params) => {
      const name = validDataManagementName(params.folderName, 'Folder name')
      return {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'folders',
          attributes: {
            name,
            extension: {
              type: extensionTypes(params.projectId, parseFolderKind(params.folderKind)).folder,
              version: '1.0',
            },
          },
          relationships: {
            parent: {
              data: { type: 'folders', id: requireUrn(params.parentFolderId, 'parentFolderId') },
            },
          },
        },
      }
    },
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folder: mapFolder(resourceOf(body)) } }
  },
  outputs: {
    folder: {
      type: 'json',
      description: 'The new folder',
      properties: FOLDER_OUTPUT_PROPERTIES,
    },
  },
}
