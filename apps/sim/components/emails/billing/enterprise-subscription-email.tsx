import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { getBaseUrl } from '@/lib/core/utils/urls'

interface EnterpriseSubscriptionEmailProps {
  userName?: string
  loginLink?: string
}

export function EnterpriseSubscriptionEmail({
  userName,
  loginLink,
}: EnterpriseSubscriptionEmailProps) {
  const baseUrl = getBaseUrl()
  const effectiveLoginLink = loginLink || `${baseUrl}/login`

  return (
    <EmailLayout
      preview={`Your Enterprise Plan is now active on Sim`}
      recipientName={userName}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Your Enterprise plan is now active. You can invite teammates to your organization and start
        building.
      </Text>
      <EmailButton href={effectiveLoginLink}>Open Sim</EmailButton>
    </EmailLayout>
  )
}

export default EnterpriseSubscriptionEmail
