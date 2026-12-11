import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsUpdateFolderParams,
  AutodeskDocsUpdateFolderResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  FOLDER_OUTPUT_PROPERTIES,
  JSON_API_VERSION,
  mapFolder,
  PROJECT_ID_PARAM,
  projectPath,
  requireUrn,
  resourceOf,
  urnSegment,
  validDataManagementName,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * The `ModifyFolderPayload` body: only the changes the caller asked for, so an untouched name,
 * parent, or deleted state is left as it is.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/reference/http/projects-project_id-folders-folder_id-PATCH/
 */
function modifyFolderBody(params: AutodeskDocsUpdateFolderParams) {
  const folderName = params.folderName?.trim()
  const parentFolderId = params.parentFolderId?.trim()
  const hidden = typeof params.hidden === 'boolean' ? params.hidden : undefined
  if (!folderName && !parentFolderId && hidden === undefined) {
    throw new Error('Give a new name, a folder to move it to, or a deleted state to change')
  }
  return {
    jsonapi: JSON_API_VERSION,
    data: {
      type: 'folders',
      id: requireUrn(params.folderId, 'folderId'),
      attributes: {
        ...(folderName ? { name: validDataManagementName(folderName, 'Folder name') } : {}),
        ...(hidden === undefined ? {} : { hidden }),
      },
      ...(parentFolderId
        ? { relationships: { parent: { data: { type: 'folders', id: parentFolderId } } } }
        : {}),
    },
  }
}

export const autodeskDocsUpdateFolderTool: ToolConfig<
  AutodeskDocsUpdateFolderParams,
  AutodeskDocsUpdateFolderResponse
> = {
  id: 'autodesk_docs_update_folder',
  name: 'Autodesk Docs Update Folder',
  description:
    'Rename a folder, move it under another folder, or delete or restore it (ACC and BIM 360 delete a folder by hiding it, and restore it by unhiding it).',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder to change (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
    folderName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New folder name, 1 to 255 characters, without < > : " / \\ | ? * or control characters. Leave empty to keep the name.',
    },
    parentFolderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Folder to move this folder into. Leave empty to keep it where it is.',
    },
    hidden: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'true deletes the folder, false restores a deleted one (ACC and BIM 360). Leave unset to keep its state.',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${projectPath(params.projectId)}/folders/${urnSegment(params.folderId, 'folderId')}`
      ),
    method: 'PATCH',
    headers: (params) => dataManagementHeaders(params, { json: true }),
    body: (params) => modifyFolderBody(params),
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { folder: mapFolder(resourceOf(body)) } }
  },
  outputs: {
    folder: {
      type: 'json',
      description: 'The folder after the change',
      properties: FOLDER_OUTPUT_PROPERTIES,
    },
  },
}
