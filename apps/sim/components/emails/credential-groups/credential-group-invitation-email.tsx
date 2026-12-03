import { Link, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailLayout } from '@/components/emails/components'

export type CredentialGroupInvitationOwner =
  | { kind: 'organization'; name: string }
  | { kind: 'workspace'; name: string; credentialGroupName: string }

interface CredentialGroupInvitationEmailProps {
  recipientEmail: string
  /** Absent when a workflow issued the invitation: there is no person to name. */
  inviterName?: string
  /**
   * Who collects the accounts. An organization has one Credential Group, so only a workspace
   * group is named.
   */
  owner: CredentialGroupInvitationOwner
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
  owner,
  invitationLink,
  searchProviderName,
  workflowRequest,
}: CredentialGroupInvitationEmailProps) {
  const providerName = searchProviderName ?? workflowRequest?.providerName
  const ownerName = owner.name
  return (
    <EmailLayout
      preview={
        workflowRequest
          ? `${ownerName} asked you to connect ${workflowRequest.providerName}`
          : inviterName
            ? `${inviterName} invited you to connect accounts for ${ownerName}`
            : `You have been invited to connect accounts for ${ownerName}`
      }
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>Hello,</Text>
      <Text style={baseStyles.paragraph}>
        {workflowRequest ? (
          <>
            <strong>{workflowRequest.workflowName}</strong> in <strong>{ownerName}</strong> asked
            you to connect {workflowRequest.providerName}.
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
                <strong>{ownerName}</strong>.
              </>
            ) : (
              <>
                to connect accounts for{' '}
                {owner.kind === 'workspace' ? (
                  <>
                    <strong>{owner.credentialGroupName}</strong> in the <strong>{ownerName}</strong>{' '}
                    workspace
                  </>
                ) : (
                  <strong>{ownerName}</strong>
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
          ? `Sign in or create a Sim account with ${recipientEmail} to continue. Sim will send you to ${workflowRequest.providerName} to sign in and will never ask for your ${workflowRequest.providerName} password. If you did not expect this request, you can ignore it.`
          : 'If you do not accept within 7 days, this private link expires. Sim will send you to each provider to sign in and will never ask for your provider password. If you did not expect this invitation, you can ignore it.'}
      </Text>
    </EmailLayout>
  )
}

export default CredentialGroupInvitationEmail
