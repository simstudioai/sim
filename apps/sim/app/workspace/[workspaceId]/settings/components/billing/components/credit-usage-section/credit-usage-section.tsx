'use client'

import { ChipLink } from '@sim/emcn'
import { formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageSummary } from '@/hooks/queries/usage-logs'

/** Period the compact Billing glance summarizes; the full page offers finer control. */
const SUMMARY_PERIOD = '30d'

/**
 * Compact "how much have I used" glance in Billing settings — a single total
 * plus a link to the full, filterable Credit usage page. Shown to every plan
 * except Enterprise, which manages billing out-of-band.
 */
interface CreditUsageSectionProps {
  href?: string
}

export function CreditUsageSection({
  href = '/account/settings/billing/credit-usage',
}: CreditUsageSectionProps) {
  const { data: totalCredits, isPending, isError } = useUsageSummary(SUMMARY_PERIOD)

  return (
    <SettingsSection label='Credit usage'>
      <SettingsRow label='Last 30 days'>
        {!isPending && !isError && (
          <span className='text-sm text-[var(--text-primary)]'>
            {formatCreditsLabel(totalCredits ?? 0)}
          </span>
        )}
        <ChipLink variant='border-shadow' href={href}>
          View credit usage
        </ChipLink>
      </SettingsRow>
    </SettingsSection>
  )
}
