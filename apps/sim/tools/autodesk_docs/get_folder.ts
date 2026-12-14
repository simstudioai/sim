import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetFolderParams,
  AutodeskDocsGetFolderResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  FOLDER_OUTPUT_PROPERTIES,
  mapFolder,
  PROJECT_ID_PARAM,
  projectPath,
  resourceOf,
  urnSegment,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskDocsGetFolderTool: ToolConfig<
  AutodeskDocsGetFolderParams,
  AutodeskDocsGetFolderResponse
> = {
  id: 'autodesk_docs_get_folder',
  name: 'Autodesk Docs Get Folder',
  description: 'Get one folder in an Autodesk project, including its path and item count.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder ID (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/folders/${urnSegment(params.folderId, 'folderId')}`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folder: mapFolder(resourceOf(body)) } }
  },
  outputs: {
    folder: { type: 'json', description: 'The folder', properties: FOLDER_OUTPUT_PROPERTIES },
  },
}
