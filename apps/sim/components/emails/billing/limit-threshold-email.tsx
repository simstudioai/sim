import { Text } from '@react-email/components'
import { baseStyles } from '@/components/emails/_styles'
import { EmailButton, EmailLayout } from '@/components/emails/components'
import { UPGRADE_REASON_COPY, type UpgradeReason } from '@/lib/billing/upgrade-reasons'

interface LimitThresholdEmailProps {
  /** `warning` = approaching the limit (~80%); `reached` = at/over the limit. */
  kind: 'warning' | 'reached'
  /** Limit category, drives the shared copy. */
  reason: UpgradeReason
  userName?: string
  /** Pre-formatted current usage, e.g. "4.2 GB", "48,000 rows", "9 seats". */
  usageLabel: string
  /** Pre-formatted limit, e.g. "5 GB", "50,000 rows", "10 seats". */
  limitLabel: string
  percentUsed: number
  upgradeLink: string
}

/**
 * Single template for the per-category usage-limit emails (storage, tables,
 * seats). Copy comes from {@link UPGRADE_REASON_COPY} so the email language
 * matches the upgrade-page header the user lands on.
 */
export function LimitThresholdEmail({
  kind,
  reason,
  userName,
  usageLabel,
  limitLabel,
  percentUsed,
  upgradeLink,
}: LimitThresholdEmailProps) {
  const copy = UPGRADE_REASON_COPY[reason]
  const lead = kind === 'reached' ? copy.reachedLead : copy.warningLead
  const previewText = `Sim: ${lead}`

  return (
    <EmailLayout preview={previewText} recipientName={userName} showUnsubscribe={true}>
      <Text style={baseStyles.paragraph}>
        {lead} Usage is at {usageLabel} of {limitLabel} ({percentUsed}%).
      </Text>
      <Text style={baseStyles.paragraph}>Upgrade your plan for more {copy.noun}.</Text>
      <EmailButton href={upgradeLink}>Upgrade</EmailButton>
    </EmailLayout>
  )
}

export default LimitThresholdEmail
