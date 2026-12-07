'use client'

import { BarChart } from '@sim/emcn/chart/charts'
import { Meter } from '@sim/emcn/meter'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import type { useUsageOverview } from '@/app/(product)/_lib/data/usage'
import { LOCALE } from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/usage/usage-section.module.css'

/**
 * One window's credits: the count and how it moved, the limit as a meter that turns to warning past
 * it, and the credits by source.
 */
export function UsageCredits({
  label,
  overview,
}: {
  label: string
  overview: ReturnType<typeof useUsageOverview>
}) {
  const { chart } = overview
  return (
    <section className={styles.block} aria-label={label} data-dimmed={overview.dimmed || undefined}>
      <h2 data-type='T043'>{label}</h2>
      {chart.loaded && (
        <div className={styles.figure}>
          <span data-type='T076'>{chart.used.toLocaleString(LOCALE)}</span>
          <span className={styles.muted} data-type='T043'>
            {chart.used === 1 ? 'credit' : 'credits'}
          </span>
          {chart.deltaLabel && (
            <StatusTag label={chart.deltaLabel} intent={chart.deltaRose ? 'warning' : 'neutral'} />
          )}
        </div>
      )}
      {chart.loaded && chart.limit !== null && (
        <Meter label='Credit limit' value={chart.used} max={chart.limit} />
      )}
      {overview.failed ? (
        <FailureNotice message='Couldn’t load credits.' onRetry={overview.retry} />
      ) : !chart.loaded ? null : (
        <BarChart
          title='Credits by source'
          bars={chart.bars}
          series={chart.series}
          seriesTotals={chart.seriesTotals}
          hideEmptySeries
        />
      )}
    </section>
  )
}
