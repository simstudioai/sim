import type { GoogleDriveLabel, GoogleDriveToolParams } from '@/tools/google_drive/types'
import { LABEL_OUTPUT_PROPERTIES } from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveModifyLabelsParams extends GoogleDriveToolParams {
  fileId: string
  labelModifications: unknown
}

interface GoogleDriveModifyLabelsResponse extends ToolResponse {
  output: {
    modifiedLabels: GoogleDriveLabel[]
  }
}

/**
 * Accepts the modifications as an array, a `{ labelModifications }` object, a single
 * modification object (has `labelId`), or JSON of any of these.
 */
function parseLabelModifications(value: unknown): unknown[] {
  let parsed = value
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      throw new Error('Label modifications must be valid JSON')
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    parsed =
      'labelId' in parsed
        ? [parsed]
        : (parsed as { labelModifications?: unknown }).labelModifications
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Label modifications must be a non-empty array')
  }
  return parsed
}

export const modifyLabelsTool: ToolConfig<
  GoogleDriveModifyLabelsParams,
  GoogleDriveModifyLabelsResponse
> = {
  id: 'google_drive_modify_labels',
  name: 'Modify Google Drive File Labels',
  description:
    'Apply, update, or remove labels and their field values on a file in Google Drive, all at once',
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
    fileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file to modify labels on',
    },
    labelModifications: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Array of label modifications: [{"labelId": "...", "removeLabel": false, "fieldModifications": [{"fieldId": "...", "setTextValues": ["..."]}]}]. Field modifications use one of setTextValues, setSelectionValues, setIntegerValues, setDateValues, setUserValues, or unsetValues',
    },
  },

  request: {
    url: (params) =>
      `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/modifyLabels`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      labelModifications: parseLabelModifications(params.labelModifications),
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        modifiedLabels: (data.modifiedLabels ?? []) as GoogleDriveLabel[],
      },
    }
  },

  outputs: {
    modifiedLabels: {
      type: 'array',
      description: 'Labels that were added or changed',
      items: {
        type: 'object',
        properties: LABEL_OUTPUT_PROPERTIES,
      },
    },
  },
}
