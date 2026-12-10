import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsDownloadFileParams,
  AutodeskDocsDownloadFileResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  PROJECT_ID_PARAM,
  VERSION_ID_PARAM,
  VERSION_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_docs/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskDocsDownloadFileTool: InternalToolConfig<
  AutodeskDocsDownloadFileParams,
  AutodeskDocsDownloadFileResponse
> = {
  id: 'autodesk_docs_download_file',
  name: 'Autodesk Docs Download File',
  description:
    'Download a version of an Autodesk file (or the latest version of an item) as a Sim file, up to 100 MB.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    versionId: {
      ...VERSION_ID_PARAM,
      description:
        'Version to download (e.g., "urn:adsk.wipprod:fs.file:vf.abc123?version=2"). Leave empty to download the latest version of Item ID.',
    },
    itemId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Item (file) whose latest version to download, used when Version ID is empty (e.g., "urn:adsk.wipprod:dm.lineage:abc123")',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the downloaded file (defaults to the version file name)',
    },
  },
  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      userId: params.userId ?? null,
      projectId: params.projectId,
      versionId: params.versionId ?? null,
      itemId: params.itemId ?? null,
      fileName: params.fileName ?? null,
    }),
  },
  outputs: {
    file: { type: 'file', description: 'The downloaded file, stored in execution files' },
    version: {
      type: 'json',
      description: 'The version that was downloaded',
      properties: VERSION_OUTPUT_PROPERTIES,
    },
  },
}
