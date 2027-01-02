import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { ProUpgradeOffer } from '@/components/emails/billing/pro-upgrade-offer'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'

interface FreeTierUpgradeEmailProps {
  userName?: string
  percentUsed: number
  currentUsage: number
  limit: number
  upgradeLink: string
}

export function FreeTierUpgradeEmail({
  userName,
  percentUsed,
  currentUsage,
  limit,
  upgradeLink,
}: FreeTierUpgradeEmailProps) {
  const previewText = `Sim: You've used ${percentUsed}% of your free credits`

  return (
    <EmailLayout preview={previewText} recipientName={userName} showUnsubscribe={true}>
      <Text style={baseStyles.paragraph}>
        You&apos;ve used {formatCount(dollarsToCredits(currentUsage))} of your{' '}
        {formatCount(dollarsToCredits(limit))} free credits ({percentUsed}%). Upgrade to Pro to keep
        building without interruption.
      </Text>
      <ProUpgradeOffer />
      <EmailButton href={upgradeLink}>Upgrade to Pro</EmailButton>
    </EmailLayout>
  )
}

export default FreeTierUpgradeEmail
