import type { OneDriveToolParams, OneDriveUploadResponse } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM } from '@/tools/onedrive/utils'
import type { InternalToolConfig } from '@/tools/types'

export const uploadTool: InternalToolConfig<OneDriveToolParams, OneDriveUploadResponse> = {
  id: 'onedrive_upload',
  name: 'Upload to OneDrive',
  description:
    'Upload a file to OneDrive. Stored files over 250 MB are sent in fragments through an upload session (generated documents and pages stay limited to 250 MB)',
  version: '1.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'onedrive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the OneDrive API',
    },
    driveId: DRIVE_ID_PARAM,
    fileName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The name of the file to upload (e.g., "report.pdf", "data.xlsx")',
    },
    file: {
      type: 'file',
      required: false,
      visibility: 'user-only',
      description: 'The file to upload (binary)',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The text content to upload (if no file is provided)',
    },
    mimeType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The MIME type of the file to create (e.g., text/plain for .txt, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet for .xlsx)',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Folder ID to upload the file to (e.g., "01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36M")',
    },
    conflictBehavior: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'What to do when a file with the same name exists: "replace", "rename", or "fail". When unset, Graph applies its default behavior',
    },
  },

  operation: {
    input: (params) => {
      return {
        accessToken: params.accessToken,
        driveId: params.driveId ?? null,
        fileName: params.fileName,
        file: params.file ?? null,
        content: params.content ?? null,
        folderId: params.folderId ?? null,
        mimeType: params.mimeType ?? null,
        values: params.values ?? null,
        conflictBehavior: params.conflictBehavior ?? null,
      }
    },
  },

  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Failed to upload file')
    return data
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the file was uploaded successfully' },
    file: {
      type: 'object',
      description:
        'The uploaded file object with metadata including id, name, webViewLink, webContentLink, timestamps, parentReference, eTag, createdBy, and lastModifiedBy',
    },
  },
}
