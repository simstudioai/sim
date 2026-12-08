import { Text } from '@react-email/components'
import { createLogger } from '@sim/logger'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { INVITATION_EXPIRY_DAYS } from '@/lib/invitations/expiry'

interface InvitationEmailProps {
  inviterName?: string
  organizationName?: string
  inviteLink?: string
}

const logger = createLogger('InvitationEmail')

export function InvitationEmail({
  inviterName = 'A team member',
  organizationName = 'an organization',
  inviteLink = '',
}: InvitationEmailProps) {
  const baseUrl = getBaseUrl()

  let enhancedLink = inviteLink

  if (inviteLink && !inviteLink.includes('token=')) {
    try {
      const url = new URL(inviteLink)
      const invitationId = url.pathname.split('/').pop()
      if (invitationId) {
        enhancedLink = `${baseUrl}/invite/${invitationId}?token=${invitationId}`
      }
    } catch (e) {
      logger.error('Error parsing invite link:', e)
    }
  }

  return (
    <EmailLayout
      preview={`You've been invited to join ${organizationName} on Sim`}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        <EmailStrong>{inviterName}</EmailStrong> invited you to join{' '}
        <EmailStrong>{organizationName}</EmailStrong> on Sim.
      </Text>
      <EmailButton href={enhancedLink}>Accept invitation</EmailButton>
      <Text style={baseStyles.paragraph}>
        This invitation expires in {INVITATION_EXPIRY_DAYS} days. If you weren&apos;t expecting it,
        you can ignore this email.
      </Text>
    </EmailLayout>
  )
}

export default InvitationEmail
