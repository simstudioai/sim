import type { GoogleDrivePermission, GoogleDriveToolParams } from '@/tools/google_drive/types'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveUpdatePermissionParams extends GoogleDriveToolParams {
  fileId: string
  permissionId: string
  role?: string
  expirationTime?: string
  removeExpiration?: boolean
  transferOwnership?: boolean
}

interface GoogleDriveUpdatePermissionResponse extends ToolResponse {
  output: {
    permission: GoogleDrivePermission
  }
}

export const updatePermissionTool: ToolConfig<
  GoogleDriveUpdatePermissionParams,
  GoogleDriveUpdatePermissionResponse
> = {
  id: 'google_drive_update_permission',
  name: 'Update Google Drive Permission',
  description: "Change a permission's role or expiration on a file in Google Drive",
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
      description: 'The ID of the file the permission is on',
    },
    permissionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the permission to update (use List Permissions to find)',
    },
    role: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New role: owner, organizer, fileOrganizer, writer, commenter, or reader. owner transfers ownership directly, which works only within a Google Workspace domain; Google rejects it for consumer (non-Workspace) accounts, which need its pending-owner flow instead',
    },
    expirationTime: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'RFC 3339 time when the permission expires. Only for user and group permissions; must be in the future and at most one year out',
    },
    removeExpiration: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to remove the expiration date from the permission',
    },
    transferOwnership: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Confirms an ownership transfer. Sent as true whenever role is owner, which Google requires. Consumer (non-Workspace) accounts are rejected: they need Google's pending-owner flow",
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/permissions/${safeUrlPathSegment(params.permissionId, 'permissionId')}`
      )
      url.searchParams.append('supportsAllDrives', 'true')
      url.searchParams.append(
        'fields',
        'id,type,role,emailAddress,displayName,domain,expirationTime,deleted,allowFileDiscovery,pendingOwner'
      )
      if (params.transferOwnership || params.role?.trim() === 'owner') {
        url.searchParams.append('transferOwnership', 'true')
      }
      if (params.removeExpiration) {
        url.searchParams.append('removeExpiration', 'true')
      }
      return url.toString()
    },
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      const role = params.role?.trim()
      if (role) {
        body.role = role
      }
      const expirationTime = params.expirationTime?.trim()
      if (expirationTime && !params.removeExpiration) {
        body.expirationTime = expirationTime
      }
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        permission: {
          id: data.id ?? null,
          type: data.type ?? null,
          role: data.role ?? null,
          emailAddress: data.emailAddress ?? null,
          displayName: data.displayName ?? null,
          domain: data.domain ?? null,
          expirationTime: data.expirationTime ?? null,
          deleted: data.deleted ?? false,
          allowFileDiscovery: data.allowFileDiscovery ?? null,
          pendingOwner: data.pendingOwner ?? false,
        },
      },
    }
  },

  outputs: {
    permission: {
      type: 'json',
      description: 'The updated permission',
      properties: {
        id: { type: 'string', description: 'Permission ID' },
        type: { type: 'string', description: 'Grantee type (user, group, domain, anyone)' },
        role: { type: 'string', description: 'Permission role' },
        emailAddress: { type: 'string', description: 'Email of the grantee', optional: true },
        displayName: { type: 'string', description: 'Display name of the grantee', optional: true },
        domain: { type: 'string', description: 'Domain of the grantee', optional: true },
        expirationTime: { type: 'string', description: 'Expiration time', optional: true },
        deleted: { type: 'boolean', description: 'Whether grantee is deleted' },
        allowFileDiscovery: {
          type: 'boolean',
          description: 'Whether the file is discoverable through search (domain and anyone only)',
          optional: true,
        },
        pendingOwner: {
          type: 'boolean',
          description: 'Whether the grantee is a pending owner of the file',
          optional: true,
        },
      },
    },
  },
}
