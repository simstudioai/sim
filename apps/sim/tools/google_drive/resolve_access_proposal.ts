import type { GoogleDriveToolParams } from '@/tools/google_drive/types'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveResolveAccessProposalParams extends GoogleDriveToolParams {
  fileId: string
  proposalId: string
  action: 'ACCEPT' | 'DENY'
  roles?: string
  view?: string
  sendNotification?: boolean
}

interface GoogleDriveResolveAccessProposalResponse extends ToolResponse {
  output: {
    resolved: boolean
    fileId: string
    proposalId: string
    action: string
  }
}

/** Comma-separated roles to the array Google expects. */
function parseRoles(roles: string | undefined): string[] {
  return (roles ?? '')
    .split(',')
    .map((role) => role.trim())
    .filter(Boolean)
}

function normalizeAction(action: string | undefined): string {
  return (action ?? '').trim().toUpperCase()
}

export const resolveAccessProposalTool: ToolConfig<
  GoogleDriveResolveAccessProposalParams,
  GoogleDriveResolveAccessProposalResponse
> = {
  id: 'google_drive_resolve_access_proposal',
  name: 'Resolve Google Drive Access Request',
  description: 'Approve or deny a pending request for access to a file in Google Drive',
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
      description: 'The ID of the file the access request is for',
    },
    proposalId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the access request (use List Access Requests to find)',
    },
    action: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ACCEPT to grant access or DENY to reject the request',
    },
    roles: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated roles to grant (writer, commenter, reader). Required when action is ACCEPT; ignored for DENY',
    },
    view: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'View to grant access to; only "published" is supported',
    },
    sendNotification: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to email the requester about the decision',
    },
  },

  request: {
    url: (params) =>
      `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/accessproposals/${safeUrlPathSegment(params.proposalId, 'proposalId')}:resolve`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const action = normalizeAction(params.action)
      if (action !== 'ACCEPT' && action !== 'DENY') {
        throw new Error('Action must be ACCEPT or DENY')
      }
      const roles = parseRoles(params.roles)
      if (action === 'ACCEPT' && roles.length === 0) {
        throw new Error('At least one role is required to accept an access request')
      }
      const body: Record<string, unknown> = { action }
      if (action === 'ACCEPT') {
        body.role = roles
      }
      if (params.view?.trim()) {
        body.view = params.view.trim()
      }
      if (params.sendNotification !== undefined) {
        body.sendNotification = params.sendNotification
      }
      return body
    },
  },

  transformResponse: async (_response: Response, params) => ({
    success: true,
    output: {
      resolved: true,
      fileId: params?.fileId ?? '',
      proposalId: params?.proposalId ?? '',
      action: normalizeAction(params?.action),
    },
  }),

  outputs: {
    resolved: { type: 'boolean', description: 'Whether the access request was resolved' },
    fileId: { type: 'string', description: 'The ID of the file' },
    proposalId: { type: 'string', description: 'The ID of the resolved access request' },
    action: { type: 'string', description: 'The decision applied (ACCEPT or DENY)' },
  },
}
