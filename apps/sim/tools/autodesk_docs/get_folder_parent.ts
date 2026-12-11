import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsGetFolderParentParams,
  AutodeskDocsGetFolderParentResponse,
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

/** @see https://aps.autodesk.com/en/docs/data/v2/reference/http/projects-project_id-folders-folder_id-parent-GET/ */
export const autodeskDocsGetFolderParentTool: ToolConfig<
  AutodeskDocsGetFolderParentParams,
  AutodeskDocsGetFolderParentResponse
> = {
  id: 'autodesk_docs_get_folder_parent',
  name: 'Autodesk Docs Get Folder Parent',
  description:
    'Get the folder that contains a folder, to walk up the folder tree. Every folder except the project root has a parent.',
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
      description: 'Folder whose parent to get (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/folders/${urnSegment(params.folderId, 'folderId')}/parent`
      ),
    method: 'GET',
    headers: (params) => dataManagementHeaders(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folder: mapFolder(resourceOf(body)) } }
  },
  outputs: {
    folder: {
      type: 'json',
      description: 'The folder containing the given folder',
      properties: FOLDER_OUTPUT_PROPERTIES,
    },
  },
}
