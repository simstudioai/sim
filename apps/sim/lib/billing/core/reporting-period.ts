import { toRecord } from '@sim/utils/object'
import { defaultBillingPeriod } from '@/lib/billing/core/billing-period'
import { isEnterprise } from '@/lib/billing/plan-helpers'

export const ENTERPRISE_REPORTING_PERIOD_ANCHOR_METADATA_KEY = 'reportingPeriodAnchorDate'
const ENTERPRISE_REPORTING_PERIOD_INTERVAL_METADATA_KEY = 'reportingPeriodInterval'

export type BillingInterval = 'month' | 'year'
export type UsagePeriodSource = 'reporting' | 'stripe' | 'default'

export interface ResolvedUsagePeriod {
  start: Date
  end: Date
  source: UsagePeriodSource
  anchorDate: string | null
  interval: BillingInterval | null
}

export interface ResolvedEnterpriseReportingPeriod extends ResolvedUsagePeriod {
  source: 'reporting'
  anchorDate: string
  interval: BillingInterval
}

interface SubscriptionPeriodInput {
  plan?: string | null
  billingInterval?: string | null
  metadata?: unknown
  periodStart?: Date | null
  periodEnd?: Date | null
  usagePeriod?: ResolvedUsagePeriod | null
}

function parseDateOnly(value: unknown): { value: string; date: Date } | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null
  return { value, date }
}

function parseBillingInterval(value: unknown): BillingInterval | null {
  return value === 'month' || value === 'year' ? value : null
}

function calendarDateAtOffset(anchor: Date, monthOffset: number): Date {
  const targetMonth = anchor.getUTCMonth() + monthOffset
  const targetYear = anchor.getUTCFullYear() + Math.floor(targetMonth / 12)
  const normalizedMonth = ((targetMonth % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(anchor.getUTCDate(), lastDay)))
}

export function resolveEnterpriseReportingPeriod(
  anchorDate: string,
  interval: BillingInterval,
  now: Date = new Date()
): ResolvedEnterpriseReportingPeriod | null {
  const parsed = parseDateOnly(anchorDate)
  if (!parsed || parsed.date.getTime() > now.getTime()) return null

  const intervalMonths = interval === 'year' ? 12 : 1
  const elapsedMonths =
    (now.getUTCFullYear() - parsed.date.getUTCFullYear()) * 12 +
    now.getUTCMonth() -
    parsed.date.getUTCMonth()
  let intervalOffset = Math.max(0, Math.floor(elapsedMonths / intervalMonths))
  let start = calendarDateAtOffset(parsed.date, intervalOffset * intervalMonths)
  if (start.getTime() > now.getTime()) {
    intervalOffset = Math.max(0, intervalOffset - 1)
    start = calendarDateAtOffset(parsed.date, intervalOffset * intervalMonths)
  }
  const end = calendarDateAtOffset(parsed.date, (intervalOffset + 1) * intervalMonths)

  return {
    start,
    end,
    source: 'reporting',
    anchorDate: parsed.value,
    interval,
  }
}

export function resolveSubscriptionUsagePeriod(
  subscription: SubscriptionPeriodInput | null | undefined,
  now: Date = new Date()
): ResolvedUsagePeriod | null {
  if (
    subscription?.usagePeriod &&
    subscription.usagePeriod.end.getTime() > subscription.usagePeriod.start.getTime()
  ) {
    return subscription.usagePeriod
  }
  if (subscription && isEnterprise(subscription.plan)) {
    const metadata = toRecord(subscription.metadata)
    const anchor = metadata[ENTERPRISE_REPORTING_PERIOD_ANCHOR_METADATA_KEY]
    const interval =
      parseBillingInterval(metadata[ENTERPRISE_REPORTING_PERIOD_INTERVAL_METADATA_KEY]) ??
      parseBillingInterval(subscription.billingInterval)
    if (typeof anchor === 'string' && interval) {
      const reportingPeriod = resolveEnterpriseReportingPeriod(anchor, interval, now)
      if (reportingPeriod) return reportingPeriod
    }
  }

  if (subscription?.periodStart && subscription.periodEnd) {
    return {
      start: subscription.periodStart,
      end: subscription.periodEnd,
      source: 'stripe',
      anchorDate: null,
      interval: parseBillingInterval(subscription.billingInterval),
    }
  }

  return null
}

/** Resolves a paid subscription's canonical usage window, including the open fallback window. */
export function resolveSubscriptionUsagePeriodOrDefault(
  subscription: SubscriptionPeriodInput | null | undefined,
  now: Date = new Date()
): ResolvedUsagePeriod {
  return (
    resolveSubscriptionUsagePeriod(subscription, now) ?? {
      ...defaultBillingPeriod(),
      source: 'default',
      anchorDate: null,
      interval: null,
    }
  )
}

/** A payer period at most this long is already one budget month. */
const MAX_MONTHLY_PERIOD_MS = 32 * 24 * 60 * 60 * 1000

/** `anchor` moved by whole calendar months, its day clamped to the month's last, time kept. */
function addCalendarMonths(anchor: Date, months: number): Date {
  const date = calendarDateAtOffset(anchor, months)
  date.setUTCHours(
    anchor.getUTCHours(),
    anchor.getUTCMinutes(),
    anchor.getUTCSeconds(),
    anchor.getUTCMilliseconds()
  )
  return date
}

/**
 * The month a workspace credit budget is judged in, `[start, end)`, for the payer period a run is
 * billed to (SIM-1156): a monthly payer period is the month itself; a longer one (an annual
 * subscription or reporting window) is sliced into months anchored on its start, the last slice
 * ending with the period; the open default window becomes the UTC calendar month.
 */
export function resolveBudgetMonth(
  period: { start: Date; end: Date; source?: UsagePeriodSource },
  now: Date = new Date()
): { start: Date; end: Date } {
  const { start, end } = period
  const open = defaultBillingPeriod()
  if (
    period.source === 'default' ||
    (start.getTime() === open.start.getTime() && end.getTime() === open.end.getTime())
  ) {
    return {
      start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    }
  }
  if (end.getTime() - start.getTime() <= MAX_MONTHLY_PERIOD_MS) return { start, end }

  const elapsedMonths =
    (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + now.getUTCMonth() - start.getUTCMonth()
  let offset = Math.max(0, elapsedMonths)
  let sliceStart = addCalendarMonths(start, offset)
  if (offset > 0 && sliceStart.getTime() > now.getTime()) {
    offset -= 1
    sliceStart = addCalendarMonths(start, offset)
  }
  const sliceEnd = addCalendarMonths(start, offset + 1)
  return {
    start: sliceStart,
    end:
      sliceStart.getTime() < end.getTime() && sliceEnd.getTime() > end.getTime() ? end : sliceEnd,
  }
}
