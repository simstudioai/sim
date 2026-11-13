import { LOCALE } from '@/app/(product)/_lib/shared/time'

const MISSING = '—'
/** Past seven digits a count reads more easily in compact notation. */
const EXACT_LIMIT = 10_000_000

const compactCount = new Intl.NumberFormat(LOCALE, {
  notation: 'compact',
  maximumFractionDigits: 1,
})
/** Up to two decimals, for Compute Units. */
const units = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 })

/** Elapsed milliseconds, from `420 ms` through `2.4s`, `2m 14s` and `3h 5m` to `1d 2h`. */
export function formatDuration(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return MISSING
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  if (seconds < 9.95) return `${seconds.toFixed(1)}s`
  // Whole seconds first, so 119.6s reads 2m 0s rather than 1m 60s.
  const whole = Math.round(seconds)
  if (whole < 60) return `${whole}s`
  const minutes = Math.floor(whole / 60)
  if (minutes < 60) return `${minutes}m ${whole % 60}s`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

/** Past six digits, a list lane reads Compute Units in compact notation; facts keep the exact amount. */
const COMPACT_UNITS_LIMIT = 100_000

/** Compute Units; an unknown amount stays unknown rather than reading as zero. */
export function formatComputeUnits(
  value: number | null | undefined,
  length: 'exact' | 'compact' = 'exact'
) {
  if (value == null || !Number.isFinite(value)) return MISSING
  const limit = length === 'compact' ? COMPACT_UNITS_LIMIT : EXACT_LIMIT
  return Math.abs(value) >= limit ? compactCount.format(value) : units.format(value)
}
