'use client'

import { ChipLink } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { readableData } from '@/lib/api/client/errors'
import { formatCreditsLabel } from '@/lib/billing/credits/conversion'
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
  const summary = useUsageSummary(SUMMARY_PERIOD)
  const totalCredits = readableData(summary)

  return (
    <SettingsSection label='Credit usage'>
      {summary.isError && <QueryLoadError query={summary} fallback="Couldn't load credit usage" />}
      <SettingsRow label='Last 30 days'>
        {totalCredits !== undefined && (
          <span className='text-sm text-[var(--text-primary)]'>
            {formatCreditsLabel(totalCredits)}
          </span>
        )}
        <ChipLink variant='border-shadow' href={href}>
          View credit usage
        </ChipLink>
      </SettingsRow>
    </SettingsSection>
  )
}
