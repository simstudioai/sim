import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { ProUpgradeOffer } from '@/components/emails/billing/pro-upgrade-offer'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'

interface CreditsExhaustedEmailProps {
  userName?: string
  limit: number
  upgradeLink: string
}

export function CreditsExhaustedEmail({
  userName,
  limit,
  upgradeLink,
}: CreditsExhaustedEmailProps) {
  return (
    <EmailLayout
      preview={`You've used all ${dollarsToCredits(limit).toLocaleString()} of your free Sim credits`}
      recipientName={userName}
      showUnsubscribe={true}
    >
      <Text style={baseStyles.paragraph}>
        You&apos;ve used all {dollarsToCredits(limit).toLocaleString()} of your free credits on Sim.
        Your workflows are paused until you upgrade.
      </Text>
      <ProUpgradeOffer />
      <EmailButton href={upgradeLink}>Upgrade to Pro</EmailButton>
    </EmailLayout>
  )
}

export default CreditsExhaustedEmail
