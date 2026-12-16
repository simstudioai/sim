import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsUploadFileParams,
  AutodeskDocsUploadFileResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  FOLDER_KIND_PARAM,
  ITEM_OUTPUT_PROPERTIES,
  PROJECT_ID_PARAM,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskDocsUploadFileTool: InternalToolConfig<
  AutodeskDocsUploadFileParams,
  AutodeskDocsUploadFileResponse
> = {
  id: 'autodesk_docs_upload_file',
  name: 'Autodesk Docs Upload File',
  description:
    'Upload a file (up to 100 MB) to an Autodesk project folder as a new file, or as a new version of an existing file. In ACC and BIM 360, upload to Project Files or a folder below it, not the project root.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Folder to upload a new file into (e.g., "urn:adsk.wipprod:fs.folder:co.abc123"). Ignored when Item ID is set.',
    },
    itemId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Existing item (file) to add a new version to (e.g., "urn:adsk.wipprod:dm.lineage:abc123"). Takes precedence over Folder ID. Leave empty when uploading a new file.',
    },
    file: {
      type: 'file',
      required: true,
      visibility: 'user-or-llm',
      description: 'The file to upload',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Name to store the file under. A new file defaults to the uploaded file name; a new version keeps the current file name, and fails if the uploaded file has a different extension. For a new version, a different name renames the file.',
    },
    folderKind: FOLDER_KIND_PARAM,
  },
  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      userId: params.userId ?? null,
      projectId: params.projectId,
      folderId: params.folderId ?? null,
      itemId: params.itemId ?? null,
      file: params.file ?? null,
      fileName: params.fileName ?? null,
      folderKind: params.folderKind || null,
    }),
  },
  outputs: {
    item: {
      type: 'json',
      description: 'The file (item) the upload created or added a version to',
      nullable: true,
      properties: ITEM_OUTPUT_PROPERTIES,
    },
    version: {
      type: 'json',
      description: 'The new version, or null when Autodesk does not return it',
      nullable: true,
      properties: VERSION_OUTPUT_PROPERTIES,
    },
    objectId: {
      type: 'string',
      description:
        'Storage object ID holding the uploaded bytes. For Model Derivative, use version.id or version.derivativesId instead',
    },
  },
}
