'use client'

import { Button } from '@sim/emcn/button'
import { FailureNotice } from '@sim/emcn/status'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { useCreditUsageLog, useCreditUsageSummary } from '@/app/(product)/_lib/data/credit-usage'
import { PeriodPicker } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/period-picker'
import { UsageLedger } from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-ledger'

const COLUMNS = [
  { key: 'when', label: 'When', kind: 'text' },
  { key: 'label', label: 'Event', kind: 'text' },
  { key: 'credits', label: 'Credits', kind: 'text' },
] as const

const TITLE = 'Credit usage'
const DESCRIPTION = 'Every credit-consuming event behind your usage'

/** A personal organization's glance at its owner's usage, linking to the full log. */
export function CreditUsageGlance() {
  const summary = useCreditUsageSummary()
  if (summary.status === 'pending') return <SettingsSection title={TITLE} />
  if (summary.status === 'error')
    return <FailureNotice message='Couldn’t load credit usage.' onRetry={summary.retry} />
  return (
    <SettingsSection title={TITLE}>
      <SettingsRow label={summary.total} description='Last 30 days'>
        <Button size='sm' href={summary.href}>
          View usage logs
        </Button>
      </SettingsRow>
    </SettingsSection>
  )
}

/** A personal organization's credit usage page; the section's server gate sends a team back. */
export function CreditUsage() {
  const log = useCreditUsageLog()
  return (
    <UsageLedger
      backLabel='Subscription'
      backHref={log.backHref}
      title={TITLE}
      description={DESCRIPTION}
      summary={log.total && <span data-type='T043'>Total: {log.total}</span>}
      period={
        <PeriodPicker
          options={log.periodOptions}
          value={log.period}
          customValue='custom'
          range={log.range}
          withTime
          onPreset={log.selectPeriod}
          onRange={log.applyRange}
        />
      }
      columns={COLUMNS}
      rows={log.rows.map((row) => ({
        id: row.id,
        values: { when: row.when, label: row.label, credits: row.credits },
      }))}
      loadMore={log.loadMore}
      pending={log.pending}
      failed={log.failed}
      dimmed={log.dimmed}
      retry={log.retry}
      subject='credit usage'
      emptyTitle='No credit usage in this period'
      onExport={log.exportCsv}
    />
  )
}
