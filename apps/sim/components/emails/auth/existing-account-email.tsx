import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { getBaseUrl } from '@/lib/core/utils/urls'

interface ExistingAccountEmailProps {
  username?: string
}

/**
 * Sent out-of-band when someone attempts to sign up with an email that already
 * has an account. The sign-up endpoint itself returns a generic success
 * response to avoid account enumeration, so this email is how the real account
 * owner learns of the attempt.
 */
export function ExistingAccountEmail({ username }: ExistingAccountEmailProps) {
  const loginLink = `${getBaseUrl()}/login`

  return (
    <EmailLayout
      preview={`Someone tried to sign up with your Sim email`}
      recipientName={username}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Someone just tried to create a Sim account with this email address, but you already have
        one. If this was you, sign in instead, or reset your password if you&apos;ve forgotten it.
      </Text>
      <EmailButton href={loginLink}>Sign in</EmailButton>
      <Text style={baseStyles.paragraph}>
        If this wasn&apos;t you, you can ignore this email. No account was created or changed.
      </Text>
    </EmailLayout>
  )
}

export default ExistingAccountEmail
