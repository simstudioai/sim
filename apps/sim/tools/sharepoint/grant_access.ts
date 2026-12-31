import { toBooleanFromInput } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { PERMISSION_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointPermissionsResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, mapPermission, oneOf, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/** Graph caps the invitation message at 2,000 characters. */
const MAX_MESSAGE_LENGTH = 2000

function parseRecipients(value: unknown): { email: string }[] {
  const emails = (optionalTrim(value) ?? '')
    .split(/[,;\s]+/)
    .map((email) => email.trim())
    .filter(Boolean)
  if (emails.length === 0) throw new Error('recipients must list at least one email address')
  return emails.map((email) => ({ email }))
}

export const grantAccessTool: ToolConfig<SharepointToolParams, SharepointPermissionsResponse> = {
  id: 'sharepoint_grant_access',
  name: 'Grant SharePoint Access',
  description: 'Give people read or write access to a file or folder in a SharePoint library',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'sharepoint',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the SharePoint API',
    },
    driveId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the document library (drive). Example: b!abc123def456',
    },
    driveItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file or folder',
    },
    recipients: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated email addresses. Example: ana@contoso.com, ben@contoso.com',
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
      description: 'Whether recipients must sign in to open the item. Defaults to true',
    },
    sendInvitation: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to email the recipients an invitation. Defaults to true',
    },
    message: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Message included in the invitation email (up to 2,000 characters)',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, params.driveItemId)}/invite`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      const role = oneOf(params.roles, ['read', 'write'], 'roles') ?? 'read'
      const message = optionalTrim(params.message)
      if (message && message.length > MAX_MESSAGE_LENGTH) {
        throw new Error(`message must be at most ${MAX_MESSAGE_LENGTH} characters`)
      }
      return {
        recipients: parseRecipients(params.recipients),
        roles: [role],
        requireSignIn: toBooleanFromInput(params.requireSignIn) ?? true,
        sendInvitation: toBooleanFromInput(params.sendInvitation) ?? true,
        ...(message ? { message } : {}),
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    const values = toArray<Record<string, unknown>>(data.value)
    // A 207 Multi-Status reply still grants each permission; `error` marks a recipient whose
    // invitation email could not be sent.
    const errors = values
      .filter((value) => value.error && typeof value.error === 'object')
      .map((value) => {
        const error = value.error as Record<string, unknown>
        const invitation = value.invitation as Record<string, unknown> | undefined
        return {
          email: invitation?.email as string | undefined,
          code: error.code as string | undefined,
          message: error.message as string | undefined,
        }
      })
    return { success: true, output: { permissions: values.map(mapPermission), errors } }
  },

  outputs: {
    permissions: {
      type: 'array',
      description: 'Permissions created for the recipients',
      items: { type: 'object', properties: PERMISSION_OUTPUT_PROPERTIES },
    },
    errors: {
      type: 'array',
      description:
        'Recipients whose invitation email failed (email, code, message); their access was still granted',
    },
  },
}
