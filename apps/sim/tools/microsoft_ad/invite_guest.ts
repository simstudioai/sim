import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdInviteGuestParams,
  MicrosoftAdInviteGuestResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'

export const inviteGuestTool: ToolConfig<
  MicrosoftAdInviteGuestParams,
  MicrosoftAdInviteGuestResponse
> = {
  id: 'microsoft_ad_invite_guest',
  name: 'Invite Azure AD Guest User',
  description:
    'Invite an external user to the tenant as a guest (B2B collaboration). Creates the guest account and, optionally, emails the invitation. The signed-in user needs Guest Inviter, Directory Writers or User Administrator, unless the tenant lets members invite guests.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    invitedUserEmailAddress: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Email address of the person to invite',
    },
    inviteRedirectUrl: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'URL the guest is sent to after redeeming the invitation (e.g., https://myapps.microsoft.com)',
    },
    invitedUserDisplayName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Display name for the guest',
    },
    sendInvitationMessage: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether Microsoft emails the invitation to the guest. Defaults to false.',
    },
    customizedMessageBody: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Custom message added to the invitation email. Requires sendInvitationMessage.',
    },
  },
  request: {
    url: () => microsoftGraphUrl('/v1.0/invitations'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const invitedUserEmailAddress = params.invitedUserEmailAddress?.trim()
      if (!invitedUserEmailAddress) throw new Error('Guest email address is required')
      const inviteRedirectUrl = params.inviteRedirectUrl?.trim()
      if (!inviteRedirectUrl) throw new Error('Redirect URL is required')
      const body: Record<string, unknown> = {
        invitedUserEmailAddress,
        inviteRedirectUrl,
        sendInvitationMessage: params.sendInvitationMessage === true,
      }
      const displayName = params.invitedUserDisplayName?.trim()
      if (displayName) body.invitedUserDisplayName = displayName
      const messageBody = params.customizedMessageBody?.trim()
      if (messageBody) {
        if (!body.sendInvitationMessage) {
          throw new Error('An invitation message is only sent when Send Invitation Email is on')
        }
        body.invitedUserMessageInfo = { customizedMessageBody: messageBody }
      }
      return body
    },
  },
  transformResponse: async (response: Response) => {
    const invitation = await response.json()
    return {
      success: true,
      output: {
        invitationId: invitation.id ?? null,
        invitedUserId: invitation.invitedUser?.id ?? null,
        invitedUserEmailAddress: invitation.invitedUserEmailAddress ?? null,
        inviteRedeemUrl: invitation.inviteRedeemUrl ?? null,
        status: invitation.status ?? null,
      },
    }
  },
  outputs: {
    invitationId: { type: 'string', description: 'ID of the invitation' },
    invitedUserId: { type: 'string', description: 'Object ID of the guest user that was created' },
    invitedUserEmailAddress: { type: 'string', description: 'Email address that was invited' },
    inviteRedeemUrl: {
      type: 'string',
      description:
        'Link the guest opens to accept the invitation. Anyone with the link can start redemption, and like every tool output it appears in run history.',
    },
    status: { type: 'string', description: 'Invitation status, such as PendingAcceptance' },
  },
}
