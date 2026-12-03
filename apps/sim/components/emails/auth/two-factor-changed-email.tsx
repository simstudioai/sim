import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { getBaseUrl } from '@/lib/core/utils/urls'

/** What happened to the account's second factor. */
export type TwoFactorChange = 'enabled' | 'changed' | 'disabled' | 'reset'

interface TwoFactorChangedEmailProps {
  username?: string
  change: TwoFactorChange
}

const COPY: Record<TwoFactorChange, { preview: string; body: string }> = {
  enabled: {
    preview: 'Two-factor authentication is on for your Sim account',
    body: 'Two-factor authentication was turned on for your Sim account. Signing in now asks for a code from your authenticator app.',
  },
  changed: {
    preview: 'Your Sim authenticator app was changed',
    body: 'The authenticator app for your Sim account was changed. Codes from your previous app and your previous backup codes no longer work.',
  },
  disabled: {
    preview: 'Two-factor authentication is off for your Sim account',
    body: 'Two-factor authentication was turned off for your Sim account. Signing in no longer asks for a code.',
  },
  reset: {
    preview: 'An administrator reset two-factor authentication on your Sim account',
    body: 'An administrator reset two-factor authentication on your Sim account and signed you out everywhere. If your organization requires two-factor authentication, you’ll set it up again the next time you sign in.',
  },
}

/**
 * Tells the account owner that their second factor changed. Sent for every change, so someone
 * whose session was taken over learns that their two-factor authentication was removed or
 * replaced, even if they never look at the audit log.
 */
export function TwoFactorChangedEmail({ username = '', change }: TwoFactorChangedEmailProps) {
  const { preview, body } = COPY[change]

  return (
    <EmailLayout preview={preview} showUnsubscribe={false}>
      <Text style={baseStyles.greeting}>Hello {username},</Text>
      <Text style={baseStyles.paragraph}>{body}</Text>

      <EmailButton href={`${getBaseUrl()}/login`}>Sign In</EmailButton>

      <div style={baseStyles.divider} />

      <Text style={baseStyles.footnote}>
        If you didn’t make this change, reset your password from the sign-in page right away and
        contact your administrator or Sim support.
      </Text>
    </EmailLayout>
  )
}

export default TwoFactorChangedEmail
