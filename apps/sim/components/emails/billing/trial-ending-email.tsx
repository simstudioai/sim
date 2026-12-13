import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout, EmailStrong } from '@/components/emails/components'

interface TrialEndingEmailProps {
  planName: string
  userName?: string
  /** When the trial converts, already formatted for display. */
  endsOn: string
  /** What the card is charged when the trial converts, already formatted (e.g. `$25/month`). */
  price: string
  billingLink: string
}

/** Sent a few days before a free trial converts, so the charge is never a surprise. */
export function TrialEndingEmail({
  planName,
  userName,
  endsOn,
  price,
  billingLink,
}: TrialEndingEmailProps) {
  return (
    <EmailLayout
      preview={`Sim: Your ${planName} free trial ends ${endsOn}`}
      recipientName={userName}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        Your {planName} free trial ends on <EmailStrong>{endsOn}</EmailStrong>. Your card will then
        be charged <EmailStrong>{price}</EmailStrong>, and the plan&apos;s full credits replace the
        trial allowance.
      </Text>
      <Text style={baseStyles.paragraph}>
        There&apos;s nothing to do if you want to keep {planName}. To stop before the charge, cancel
        in Settings → Subscription before {endsOn}.
      </Text>
      <EmailButton href={billingLink}>Manage subscription</EmailButton>
    </EmailLayout>
  )
}

export default TrialEndingEmail
