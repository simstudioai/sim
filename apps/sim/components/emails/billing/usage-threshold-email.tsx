import { Text } from '@react-email/components'
import { formatCount } from '@sim/utils/formatting'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'

interface UsageThresholdEmailProps {
  userName?: string
  planName: string
  percentUsed: number
  currentUsage: number
  limit: number
  ctaLink: string
  /** Set during a free trial, whose allowance is fixed until the trial ends on this date. */
  trialEndsOn?: string
}

export function UsageThresholdEmail({
  userName,
  planName,
  percentUsed,
  currentUsage,
  limit,
  ctaLink,
  trialEndsOn,
}: UsageThresholdEmailProps) {
  const copy = trialEndsOn
    ? {
        preview: `Sim: You're at ${percentUsed}% of your ${planName} trial credits`,
        status: `You're approaching the credits included in your ${planName} free trial.`,
        remedy: `Your full ${planName} allowance starts when your trial ends on ${trialEndsOn}.`,
        action: 'View billing',
      }
    : {
        preview: `Sim: You're at ${percentUsed}% of your ${planName} monthly budget`,
        status: `You're approaching your monthly budget on the ${planName} plan.`,
        remedy: 'To avoid interruptions, raise your monthly limit.',
        action: 'Review limits',
      }

  return (
    <EmailLayout preview={copy.preview} recipientName={userName} showUnsubscribe={true}>
      <Text style={baseStyles.paragraph}>
        {copy.status} You&apos;ve used {formatCount(dollarsToCredits(currentUsage))} of{' '}
        {formatCount(dollarsToCredits(limit))} credits ({percentUsed}%).
      </Text>
      <Text style={baseStyles.paragraph}>{copy.remedy}</Text>
      <EmailButton href={ctaLink}>{copy.action}</EmailButton>
    </EmailLayout>
  )
}

export default UsageThresholdEmail
