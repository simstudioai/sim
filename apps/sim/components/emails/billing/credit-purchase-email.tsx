import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'

interface CreditPurchaseEmailProps {
  userName?: string
  amount: number
  newBalance: number
}

export function CreditPurchaseEmail({ userName, amount, newBalance }: CreditPurchaseEmailProps) {
  const credits = formatCount(dollarsToCredits(amount))

  return (
    <EmailLayout
      preview={`Sim: ${credits} credits added to your account`}
      recipientName={userName}
      showUnsubscribe={false}
    >
      <Text style={baseStyles.paragraph}>
        We added {credits} credits to your account. Your new balance is{' '}
        {formatCount(dollarsToCredits(newBalance))} credits.
      </Text>
      <Text style={baseStyles.paragraph}>
        Credits apply automatically to your workflow runs. You can see your balance in Settings →
        Subscription.
      </Text>
      <EmailButton href={`${getBaseUrl()}${APP_ENTRY_PATH}`}>Open Sim</EmailButton>
    </EmailLayout>
  )
}

export default CreditPurchaseEmail
