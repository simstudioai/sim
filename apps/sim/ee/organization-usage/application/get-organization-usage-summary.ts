import type { UsagePeriodSource } from '@/lib/billing/core/reporting-period'
import {
  densifyUsageSeries,
  resolvePreviousPeriod,
  resolveUsageAnalyticsWindow,
  resolveUsageBucket,
  type UsageBucket,
  usageDaysCost,
  usageWindowBounds,
  type UsageWindowPreset,
} from '@/lib/billing/core/usage-analytics'
import { readUsageDays } from '@/lib/billing/core/usage-analytics-queries'
import { apportionCredits, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { defineAuthorizedOrganizationUsageUseCase } from '@/ee/organization-usage/application/authorized-organization-usage-use-case'
import { requireBoundedUsageWindow } from '@/ee/organization-usage/application/limits'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

export interface OrganizationUsageSummaryInput {
  organizationId: string
  maxWindowDays?: number
  preset: UsageWindowPreset
  startDate?: Date
  endDate?: Date
  timezone: string
  /** Narrows to one workspace, for the Workspaces drill-down. */
  workspaceId?: string
}

export interface OrganizationUsageSummaryResult {
  window: { start: string; end: string; source: UsagePeriodSource | 'range' }
  bucket: UsageBucket
  totals: { credits: number }
  previousTotals: { credits: number } | null
  series: Array<{ timestamp: string; credits: number; events: number }>
}

/**
 * Headline totals, the delta, and the trend series.
 *
 * All of them are summed from the source dimension's days, which the Insights overview
 * reads too: over a range or a reporting period, settled days come from the usage segment
 * cache (see `readUsageDays`), so a large organization pays for its whole window only on the
 * first read. A Stripe period is still summed from the ledger each time.
 */
export const getOrganizationUsageSummary = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readSummary,
  organizationId: (input: OrganizationUsageSummaryInput) => input.organizationId,
  async execute({ input, context }): Promise<OrganizationUsageSummaryResult> {
    const window = resolveUsageAnalyticsWindow({
      preset: input.preset,
      period: context.period,
      customStart: input.startDate,
      customEnd: input.endDate,
      timezone: input.timezone,
    })
    requireBoundedUsageWindow(window, input.maxWindowDays)
    const bucket = resolveUsageBucket(window)
    const read = {
      entity: context.billingEntity,
      timezone: input.timezone,
      workspaceId: input.workspaceId,
      dimension: 'source' as const,
    }

    /**
     * The comparison window only exists when it is exactly derivable.
     *
     * `resolvePreviousPeriod` directly, not the `previous-period` preset: that preset
     * must always return *something*, because a user who explicitly asks for the
     * previous period has to see a window — so for a stripe period it approximates one
     * by stepping back the current period's length. That approximation is fine as a
     * destination and wrong as a baseline, since Stripe periods are not equal-length
     * and the delta would silently compare against a window that is not the previous
     * period. No delta beats a delta measured against the wrong window.
     */
    const previousPeriod =
      input.preset === 'current-period' ? resolvePreviousPeriod(context.period) : null
    const comparison = previousPeriod ? { kind: 'period' as const, period: previousPeriod } : null

    const [days, previousDays] = await Promise.all([
      readUsageDays({ ...read, window }),
      comparison ? readUsageDays({ ...read, window: comparison }) : Promise.resolve(null),
    ])

    const bounds = usageWindowBounds(window)
    /**
     * One apportionment across the buckets, not a per-bucket round.
     *
     * A day costing less than half a credit rounds to zero on its own, so an
     * organization spending a fraction of a credit a day drew a flat empty chart under
     * a positive headline — the reader's conclusion being that the chart is broken.
     * Largest-remainder distributes the period's rounded total across its buckets, so
     * the bars sum to the headline and a nonzero day is never drawn as zero.
     *
     * Same routine, and the same reasoning, as the breakdown's rows-plus-remainder.
     */
    const densified = densifyUsageSeries(days, window, bucket, input.timezone)
    const apportioned = apportionCredits(
      densified.map((point, index) => ({ key: `b:${index}` as const, dollars: point.cost }))
    )
    const bucketCredits = densified.map((point, index) => ({
      timestamp: point.timestamp,
      credits: apportioned[`b:${index}`] ?? 0,
      events: point.events,
    }))

    return {
      window: {
        start: bounds.start.toISOString(),
        end: bounds.end.toISOString(),
        source: window.kind === 'range' ? 'range' : window.period.source,
      },
      bucket,
      totals: { credits: dollarsToCredits(usageDaysCost(days)) },
      previousTotals: previousDays
        ? { credits: dollarsToCredits(usageDaysCost(previousDays)) }
        : null,
      series: bucketCredits.map((point) => ({
        timestamp: point.timestamp,
        credits: point.credits,
        events: point.events,
      })),
    }
  },
})
