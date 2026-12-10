import { generateId } from '@sim/utils/id'
import type { GoogleDriveSharedDrive, GoogleDriveToolParams } from '@/tools/google_drive/types'
import { SHARED_DRIVE_FIELDS, SHARED_DRIVE_OUTPUT_PROPERTIES } from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

interface GoogleDriveCreateDriveParams extends GoogleDriveToolParams {
  name: string
  requestId?: string
}

interface GoogleDriveCreateDriveResponse extends ToolResponse {
  output: {
    drive: GoogleDriveSharedDrive
  }
}

export const createDriveTool: ToolConfig<
  GoogleDriveCreateDriveParams,
  GoogleDriveCreateDriveResponse
> = {
  id: 'google_drive_create_drive',
  name: 'Create Google Shared Drive',
  description: 'Create a new shared drive',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'google-drive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the shared drive',
    },
    requestId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Idempotency key for the creation. Reusing one that already created a drive fails with 409 instead of creating a duplicate. Generated when omitted',
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.googleapis.com/drive/v3/drives')
      url.searchParams.append('requestId', params.requestId?.trim() || generateId())
      url.searchParams.append('fields', SHARED_DRIVE_FIELDS)
      return url.toString()
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({ name: params.name }),
  },

  transformResponse: async (response: Response) => {
    const data = (await response.json()) as GoogleDriveSharedDrive
    return {
      success: true,
      output: {
        drive: data,
      },
    }
  },

  outputs: {
    drive: {
      type: 'json',
      description: 'The created shared drive',
      properties: SHARED_DRIVE_OUTPUT_PROPERTIES,
    },
  },
}
