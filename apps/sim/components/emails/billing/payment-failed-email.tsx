import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { getEmailSubject } from '@/components/emails/subjects'

interface PaymentFailedEmailProps {
  userName?: string
  amountDue: number
  lastFourDigits?: string
  billingPortalUrl: string
  failureReason?: string
}

export function PaymentFailedEmail({
  userName,
  amountDue,
  lastFourDigits,
  billingPortalUrl,
  failureReason,
}: PaymentFailedEmailProps) {
  const previewText = getEmailSubject('payment-failed')

  return (
    <EmailLayout preview={previewText} recipientName={userName} showUnsubscribe={false}>
      <Text style={baseStyles.paragraph}>
        We couldn&apos;t process your ${amountDue.toFixed(2)} payment
        {lastFourDigits && ` with the card ending in ${lastFourDigits}`}.
        {failureReason && ` ${failureReason}`}
      </Text>
      <Text style={baseStyles.paragraph}>
        Your workflows are paused until the payment goes through. Update your payment method to
        restore access.
      </Text>
      <EmailButton href={billingPortalUrl}>Update payment method</EmailButton>
    </EmailLayout>
  )
}

export default PaymentFailedEmail
