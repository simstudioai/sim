import { Link, Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'

interface TrialNotStartedEmailProps {
  planName: string
  userName?: string
  upgradeLink: string
}

/**
 * Sent instead of the welcome email when a checkout's free trial is canceled because its card is
 * prepaid, so the payer knows nothing was charged, how to start the trial, and how to subscribe
 * without one, which any card can pay for.
 */
export function TrialNotStartedEmail({
  planName,
  userName,
  upgradeLink,
}: TrialNotStartedEmailProps) {
  return (
    <EmailLayout
      preview={`Sim: Your ${planName} free trial didn't start`}
      recipientName={userName}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Prepaid cards can&apos;t start a free trial, so your {planName} trial didn&apos;t start and
        nothing was charged. You&apos;re still on the Free plan.
      </Text>
      <Text style={baseStyles.paragraph}>
        To start your trial, check out again with a credit or debit card. To pay now with any card
        instead, choose{' '}
        <Link href={upgradeLink} style={baseStyles.link}>
          Subscribe without trial
        </Link>{' '}
        on the plans page.
      </Text>
      <EmailButton href={upgradeLink}>View plans</EmailButton>
    </EmailLayout>
  )
}

export default TrialNotStartedEmail
