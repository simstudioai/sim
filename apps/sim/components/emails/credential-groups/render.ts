import { render } from '@react-email/render'
import { CredentialGroupInvitationEmail } from '@/components/emails/credential-groups/credential-group-invitation-email'

export async function renderCredentialGroupInvitationEmail(params: {
  recipientEmail: string
  inviterName?: string
  workspaceName: string
  ownerKind: 'organization' | 'workspace'
  credentialGroupName: string
  invitationLink: string
  searchProviderName?: string
  workflowRequest?: { workflowName: string; providerName: string }
}): Promise<string> {
  return await render(CredentialGroupInvitationEmail(params))
}
