/**
 * How every surface states a sponsorship's dates: the offer email, the claim page and the billing
 * page. Dates are in UTC, so one end date reads as the same day everywhere. Client-safe.
 */

/**
 * The least time before the end date in which a sponsorship's lifecycle can still change, so the
 * change reaches Stripe before the sponsored phase ends.
 */
export const SPONSORSHIP_CHANGE_WINDOW_MS = 60 * 60 * 1000

/** A date on its whole second, as Stripe keeps dates and the sponsorship table stores them. */
export function toWholeSecond(date: Date): Date {
  return new Date(toStripeSeconds(date) * 1000)
}

/** A date as Stripe's Unix seconds. */
export function toStripeSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000)
}

/** A sponsorship date in UTC: `December 8, 2026` (long) or `Dec 8, 2026` (short). */
export function formatSponsorshipDate(value: Date | string, style: 'long' | 'short' = 'long') {
  return new Date(value).toLocaleDateString('en-US', {
    year: 'numeric',
    month: style,
    day: 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * The last moment the owner can change how a sponsorship ends, {@link SPONSORSHIP_CHANGE_WINDOW_MS}
 * before it ends, as date, time and zone: `December 8, 2026 at 3:00 PM UTC`.
 */
export function formatSponsorshipChangeCutoff(endsAt: Date | string): string {
  return new Date(new Date(endsAt).getTime() - SPONSORSHIP_CHANGE_WINDOW_MS).toLocaleString(
    'en-US',
    {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      timeZoneName: 'short',
    }
  )
}
