import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsCopyFileParams,
  AutodeskDocsCopyFileResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  isBim360ProjectId,
  JSON_API_VERSION,
  mapItem,
  PROJECT_ID_PARAM,
  projectPath,
  requireUrn,
  resourceOf,
  validDataManagementName,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/** `copyFrom` applies only to ACC and BIM 360 Docs (`b.` projects), so other projects are refused. */
function requireCopyableProject(projectId: string): string {
  if (!isBim360ProjectId(projectId)) {
    throw new Error('Copying files is only available in ACC and BIM 360 projects')
  }
  return projectPath(projectId)
}

export const autodeskDocsCopyFileTool: ToolConfig<
  AutodeskDocsCopyFileParams,
  AutodeskDocsCopyFileResponse
> = {
  id: 'autodesk_docs_copy_file',
  name: 'Autodesk Docs Copy File',
  description:
    'Copy a version of a file into another folder of the same ACC or BIM 360 project, as a new file. Files in Project Files copy only to Project Files or below; Plans files only to Plans or below.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    versionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Version to copy (e.g., "urn:adsk.wipprod:fs.file:vf.abc123?version=2"); use an item tip version ID to copy the latest',
    },
    folderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Folder to copy the file into (e.g., "urn:adsk.wipprod:fs.folder:co.abc123")',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the copy (defaults to the source file name)',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(`${requireCopyableProject(params.projectId)}/items`, {
        copyFrom: requireUrn(params.versionId, 'versionId'),
      }),
    method: 'POST',
    headers: (params) => dataManagementHeaders(params, { json: true }),
    body: (params) => {
      const fileName = params.fileName?.trim()
      return {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'items',
          relationships: {
            tip: { data: { type: 'versions', id: '1' } },
            parent: { data: { type: 'folders', id: requireUrn(params.folderId, 'folderId') } },
          },
        },
        included: [
          {
            type: 'versions',
            id: '1',
            attributes: fileName ? { name: validDataManagementName(fileName, 'File name') } : {},
          },
        ],
      }
    },
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { item: mapItem(resourceOf(body), includedOf(body)) } }
  },
  outputs: {
    item: {
      type: 'json',
      description: 'The new file, with its first version when Autodesk returns it',
      properties: ITEM_OUTPUT_PROPERTIES,
    },
  },
}
