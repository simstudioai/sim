import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toRecordOrNull } from '@sim/utils/object'
import type { OhSpottedPage, OhSpottedSignal } from '@/tools/ohspotted/types'

/** Reads an `OhSpottedSignal` from an untyped OhSpotted API payload. */
export function mapOhSpottedSignal(value: unknown): OhSpottedSignal | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    signalId: toStringOrNull(record.id),
    pageId: toStringOrNull(record.target_id),
    pageName: toStringOrNull(record.target_name),
    pageUrl: toStringOrNull(record.target_url),
    kind: toStringOrNull(record.kind),
    importance: toNumberOrNull(record.importance),
    before: toStringOrNull(record.before),
    after: toStringOrNull(record.after),
    link: toStringOrNull(record.link),
    occurredAt: toStringOrNull(record.occurred_at),
    unread: toBooleanOrNull(record.unread),
  }
}

/** Reads the followed page fields of an untyped OhSpotted API payload; missing fields read as null. */
export function mapOhSpottedPage(value: unknown): OhSpottedPage {
  const record = toRecordOrNull(value) ?? {}
  return {
    pageId: toStringOrNull(record.id),
    kind: toStringOrNull(record.kind),
    url: toStringOrNull(record.url),
    name: toStringOrNull(record.name),
    headline: toStringOrNull(record.headline),
    status: toStringOrNull(record.status),
    pauseReason: toStringOrNull(record.pause_reason),
    muted: toBooleanOrNull(record.muted),
    waitingFirstRead: toBooleanOrNull(record.waiting_first_read),
    unavailable: toBooleanOrNull(record.unavailable),
    unreadSignals: toNumberOrNull(record.unread_signals),
    latestSignal: mapOhSpottedSignal(record.latest_signal),
    lastReadAt: toStringOrNull(record.last_read_at),
    addedAt: toStringOrNull(record.added_at),
  }
}

/**
 * Rejects the address of a personal LinkedIn profile (`/in/...`, `/pub/...`): this integration
 * follows company pages and job posts only, so the request is never sent for a profile.
 */
export function assertCompanyOrJobUrl(url: string): string {
  const trimmed = url.trim()
  let parsed: URL | null = null
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return trimmed
  }
  const host = parsed.hostname.toLowerCase()
  const firstSegment = parsed.pathname.split('/').filter(Boolean)[0]?.toLowerCase()
  const isLinkedIn = host === 'linkedin.com' || host.endsWith('.linkedin.com')
  if (isLinkedIn && (firstSegment === 'in' || firstSegment === 'pub')) {
    throw new Error(
      'OhSpotted follows LinkedIn company pages (linkedin.com/company/...) and job posts (linkedin.com/jobs/view/...) only, not personal profiles'
    )
  }
  return trimmed
}
