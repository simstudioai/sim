import type { OneDrivePermissionsResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import {
  DRIVE_ID_PARAM,
  driveItemUrl,
  ONEDRIVE_PERMISSION_OUTPUT_PROPERTIES,
  requireItemId,
  toOneDrivePermission,
} from '@/tools/onedrive/utils'
import type { ToolConfig } from '@/tools/types'

function parseRecipients(recipients: string | undefined): Array<{ email: string }> {
  const emails = (recipients ?? '')
    .split(/[,;\s]+/)
    .map((email) => email.trim())
    .filter(Boolean)
  if (emails.length === 0) throw new Error('At least one recipient email is required')
  return emails.map((email) => ({ email }))
}

/**
 * Grants people access to an item. Graph answers 207 Multi-Status when some recipients fail; each
 * failed entry is returned with its `error`.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-invite
 */
export const inviteTool: ToolConfig<OneDriveToolParams, OneDrivePermissionsResponse> = {
  id: 'onedrive_invite',
  name: 'Share OneDrive Item with People',
  description:
    'Give specific people read or write access to a OneDrive file or folder, optionally emailing them an invitation',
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
    fileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file or folder to share',
    },
    recipients: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email addresses to share with, separated by commas',
    },
    roles: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Access to grant: "read" (default) or "write"',
    },
    requireSignIn: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether recipients must sign in to open the item (default true)',
    },
    sendInvitation: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether to email recipients an invitation (default true). When false, access is granted without a notification',
    },
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Plain-text message included in the invitation (up to 2,000 characters)',
    },
    expirationDateTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When access expires, in yyyy-MM-ddTHH:mm:ssZ format. Not available on every account type',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/invite`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      recipients: parseRecipients(params.recipients),
      roles: [params.roles === 'write' ? 'write' : 'read'],
      requireSignIn: params.requireSignIn ?? true,
      sendInvitation: params.sendInvitation ?? true,
      ...(params.message?.trim() && { message: params.message.trim() }),
      ...(params.expirationDateTime?.trim() && {
        expirationDateTime: params.expirationDateTime.trim(),
      }),
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: { permissions: (data.value ?? []).map(toOneDrivePermission) },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the invitation request was accepted' },
    permissions: {
      type: 'array',
      description: 'The permission created for each recipient; a failed recipient carries error',
      items: { type: 'object', properties: ONEDRIVE_PERMISSION_OUTPUT_PROPERTIES },
    },
  },
}
