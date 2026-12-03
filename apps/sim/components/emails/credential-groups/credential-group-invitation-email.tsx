import { Link, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailLayout } from '@/components/emails/components'

interface CredentialGroupInvitationEmailProps {
  recipientEmail: string
  /** Absent when a workflow issued the invitation: there is no person to name. */
  inviterName?: string
  /** The organization or workspace name, per {@link ownerKind}. */
  workspaceName: string
  /** Whether the Credential Group belongs to an organization or a single workspace. */
  ownerKind: 'organization' | 'workspace'
  credentialGroupName: string
  invitationLink: string
  searchProviderName?: string
  /**
   * Set when a workflow asked for one integration. The link is then the stable connect
   * page, which signs the person in instead of expiring, so the footer says so. The workflow
   * name, chosen by its builder, appears only in the body, never in the inbox preview.
   */
  workflowRequest?: { workflowName: string; providerName: string }
}

export function CredentialGroupInvitationEmail({
  recipientEmail,
  inviterName,
  workspaceName,
  ownerKind,
  credentialGroupName,
  invitationLink,
  searchProviderName,
  workflowRequest,
}: CredentialGroupInvitationEmailProps) {
  const providerName = searchProviderName ?? workflowRequest?.providerName
  return (
    <EmailLayout
      preview={
        workflowRequest
          ? `${workspaceName} asked you to connect ${workflowRequest.providerName}`
          : inviterName
            ? `${inviterName} invited you to connect accounts for ${workspaceName}`
            : `You have been invited to connect accounts for ${workspaceName}`
      }
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>Hello,</Text>
      <Text style={baseStyles.paragraph}>
        {workflowRequest ? (
          <>
            <strong>{workflowRequest.workflowName}</strong> in <strong>{workspaceName}</strong>{' '}
            asked you to connect {workflowRequest.providerName}.
          </>
        ) : (
          <>
            {inviterName ? (
              <>
                <strong>{inviterName}</strong> invited <strong>{recipientEmail}</strong>
              </>
            ) : (
              <>
                <strong>{recipientEmail}</strong> has been invited
              </>
            )}{' '}
            {searchProviderName ? (
              <>
                to connect your {searchProviderName} account for Search in{' '}
                <strong>{workspaceName}</strong>.
              </>
            ) : (
              <>
                to connect accounts for <strong>{credentialGroupName}</strong> in{' '}
                {ownerKind === 'workspace' ? (
                  <>
                    the <strong>{workspaceName}</strong> workspace
                  </>
                ) : (
                  <strong>{workspaceName}</strong>
                )}{' '}
                on Sim.
              </>
            )}
          </>
        )}
      </Text>
      {searchProviderName && (
        <Text style={baseStyles.paragraph}>
          This requests an account connection. It does not add you as an organization member.
        </Text>
      )}

      <Link href={invitationLink} style={{ textDecoration: 'none' }}>
        <Text style={baseStyles.button}>
          {providerName ? `Connect ${providerName}` : 'Connect accounts'}
        </Text>
      </Link>

      <div style={baseStyles.divider} />

      <Text style={{ ...baseStyles.footerText, textAlign: 'left' }}>
        {workflowRequest
          ? `Sign in to Sim as ${recipientEmail} to continue. Sim will send you to ${workflowRequest.providerName} to sign in and will never ask for your ${workflowRequest.providerName} password. If you did not expect this request, you can ignore it.`
          : 'This private link expires in 7 days. Sim will send you to each provider to sign in and will never ask for your provider password. If you did not expect this invitation, you can ignore it.'}
      </Text>
    </EmailLayout>
  )
}

export default CredentialGroupInvitationEmail
