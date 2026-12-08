import { Link, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { getBaseUrl } from '@/lib/core/utils/urls'

interface WelcomeEmailProps {
  userName?: string
}

export function WelcomeEmail({ userName }: WelcomeEmailProps) {
  const baseUrl = getBaseUrl()

  return (
    <EmailLayout
      preview={`Welcome to Sim`}
      recipientName={userName}
      signOff={
        <>
          Emir
          <br />
          Co-founder, Sim
        </>
      }
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Welcome to Sim. Your account is ready, and you have 1,000 free credits to start building AI
        agents.
      </Text>
      <EmailButton href={`${baseUrl}/login`}>Get started</EmailButton>
      <Text style={baseStyles.paragraph}>
        If you have questions or feedback, reply to this email. I read every message. You can also{' '}
        <Link href={`${baseUrl}/team`} style={baseStyles.link}>
          schedule a call
        </Link>{' '}
        with our team.
      </Text>
    </EmailLayout>
  )
}

export default WelcomeEmail
