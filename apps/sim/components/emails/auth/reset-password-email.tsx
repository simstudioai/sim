import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

interface ResetPasswordEmailProps {
  username?: string
  resetLink?: string
}

export function ResetPasswordEmail({ username, resetLink = '' }: ResetPasswordEmailProps) {
  return (
    <EmailLayout
      preview={`Reset your Sim password`}
      recipientName={username}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        We received a request to reset your Sim password. This link expires in 1 hour.
      </Text>
      <EmailButton href={resetLink}>Reset password</EmailButton>
      <Text style={baseStyles.paragraph}>
        If you didn&apos;t request this, you can ignore this email.
      </Text>
    </EmailLayout>
  )
}

export default ResetPasswordEmail
