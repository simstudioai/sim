import { isIP } from 'node:net'
import type {
  BrowserKnownSession,
  BrowserKnownSessionsState,
  BrowserRecentSitesState,
  BrowserSessionEvidence,
} from '@sim/browser-protocol'
import { isSameOrSubdomain } from '@/main/browser-import/site-scope'
import type { BrowserKnownSiteSetting, ConfigStore, DesktopSettings } from '@/main/config'

const MAX_STORED_SITES = 100
const MAX_EXPOSED_SESSIONS = 20
const MAX_RECENT_SITES = 8
const SITE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000
const VISIT_WRITE_INTERVAL_MS = 60 * 60 * 1000

export interface BrowserCookieSignal {
  domain: string
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function normalizePublicHostname(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const candidate = value
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '')
  if (
    candidate.length === 0 ||
    candidate.length > 253 ||
    !candidate.includes('.') ||
    isIP(candidate) !== 0 ||
    !/^[a-z0-9.-]+$/.test(candidate)
  ) {
    return null
  }
  try {
    const parsed = new URL(`https://${candidate}`)
    return parsed.hostname === candidate ? candidate : null
  } catch {
    return null
  }
}

/** A stored port, or null when it's missing (the scheme's default) or not a valid port. */
function normalizePort(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65_535
    ? value
    : null
}

interface VisitedSite {
  hostname: string
  insecure: boolean
  /** Null on the scheme's default port, which `URL` reports as an empty string. */
  port: number | null
}

function siteFromUrl(rawUrl: string): VisitedSite | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const hostname = normalizePublicHostname(url.hostname)
    return hostname
      ? { hostname, insecure: url.protocol === 'http:', port: normalizePort(Number(url.port)) }
      : null
  } catch {
    return null
  }
}

/** The optional fields a record keeps about how the site was last reached. */
function siteAddress({ insecure, port }: Pick<VisitedSite, 'insecure' | 'port'>) {
  return { ...(insecure ? { insecure: true as const } : {}), ...(port !== null ? { port } : {}) }
}

function sanitizeRecords(
  raw: DesktopSettings['browserKnownSites'],
  now: number
): BrowserKnownSiteSetting[] {
  if (!Array.isArray(raw)) return []
  const cutoff = now - SITE_MAX_AGE_MS
  const byHostname = new Map<string, BrowserKnownSiteSetting>()
  for (const candidate of raw) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const hostname = normalizePublicHostname(candidate.hostname)
    const lastVisitedAtMs = parseTimestamp(candidate.lastVisitedAt)
    if (
      !hostname ||
      lastVisitedAtMs === null ||
      lastVisitedAtMs < cutoff ||
      lastVisitedAtMs > now
    ) {
      continue
    }
    const signInCompletedAtMs = parseTimestamp(candidate.signInCompletedAt)
    const normalized: BrowserKnownSiteSetting = {
      hostname,
      lastVisitedAt: new Date(lastVisitedAtMs).toISOString(),
      ...(signInCompletedAtMs !== null &&
      signInCompletedAtMs >= cutoff &&
      signInCompletedAtMs <= now
        ? { signInCompletedAt: new Date(signInCompletedAtMs).toISOString() }
        : {}),
      ...siteAddress({
        insecure: candidate.insecure === true,
        port: normalizePort(candidate.port),
      }),
    }
    const existing = byHostname.get(hostname)
    if (!existing || Date.parse(existing.lastVisitedAt) < lastVisitedAtMs) {
      byHostname.set(hostname, normalized)
    } else if (normalized.signInCompletedAt) {
      const previousSignIn = parseTimestamp(existing.signInCompletedAt) ?? 0
      if (signInCompletedAtMs !== null && signInCompletedAtMs > previousSignIn) {
        existing.signInCompletedAt = normalized.signInCompletedAt
      }
    }
  }
  return [...byHostname.values()]
    .sort((a, b) => Date.parse(b.lastVisitedAt) - Date.parse(a.lastVisitedAt))
    .slice(0, MAX_STORED_SITES)
}

function recordsEqual(
  left: BrowserKnownSiteSetting[] | undefined,
  right: BrowserKnownSiteSetting[]
): boolean {
  return JSON.stringify(left ?? []) === JSON.stringify(right)
}

function cookieMatchesHost(cookieDomain: string, hostname: string): boolean {
  const domain = normalizePublicHostname(cookieDomain)
  return domain !== null && isSameOrSubdomain(hostname, domain)
}

/**
 * Tracks only top-level hostnames and coarse evidence in the local desktop
 * settings file. It deliberately cannot retain cookie material or page paths.
 */
export class BrowserKnownSessionRegistry {
  constructor(
    private readonly config: ConfigStore,
    private readonly now: () => number = Date.now
  ) {}

  noteTopLevelNavigation(rawUrl: string): void {
    const site = siteFromUrl(rawUrl)
    if (!site) return
    const { hostname } = site
    const now = this.now()
    const records = sanitizeRecords(this.config.get('browserKnownSites'), now)
    const existing = records.find((record) => record.hostname === hostname)
    if (
      existing &&
      records[0]?.hostname === hostname &&
      Boolean(existing.insecure) === site.insecure &&
      (existing.port ?? null) === site.port &&
      now - Date.parse(existing.lastVisitedAt) < VISIT_WRITE_INTERVAL_MS
    ) {
      return
    }
    const updated: BrowserKnownSiteSetting = {
      hostname,
      lastVisitedAt: new Date(now).toISOString(),
      ...(existing?.signInCompletedAt ? { signInCompletedAt: existing.signInCompletedAt } : {}),
      ...siteAddress(site),
    }
    this.config.set(
      'browserKnownSites',
      [updated, ...records.filter((record) => record.hostname !== hostname)].slice(
        0,
        MAX_STORED_SITES
      )
    )
  }

  noteSignInCompleted(rawUrl: string): void {
    const site = siteFromUrl(rawUrl)
    if (!site) return
    const { hostname } = site
    const now = this.now()
    const observedAt = new Date(now).toISOString()
    const records = sanitizeRecords(this.config.get('browserKnownSites'), now)
    const updated: BrowserKnownSiteSetting = {
      hostname,
      lastVisitedAt: observedAt,
      signInCompletedAt: observedAt,
      ...siteAddress(site),
    }
    this.config.set(
      'browserKnownSites',
      [updated, ...records.filter((record) => record.hostname !== hostname)].slice(
        0,
        MAX_STORED_SITES
      )
    )
  }

  /**
   * Forgets every remembered site. The record is a browsing trail scoped to
   * whoever was signed in, so Sim sign-out must not leave it for the next
   * account.
   */
  clear(): boolean {
    this.config.set('browserKnownSites', [])
    // Not left to the debounce. Ordinary writes here can afford to coalesce,
    // but this one is an erasure the user asked for: if the process dies in
    // the coalescing window — force quit, crash, OS shutdown — the previous
    // account's browsing trail is still on disk for whoever signs in next,
    // and sign-out has already reported success.
    return this.config.flush()
  }

  /** Reads the stored trail, rewriting it when sanitizing dropped or normalized entries. */
  private readRecords(): BrowserKnownSiteSetting[] {
    const stored = this.config.get('browserKnownSites')
    const records = sanitizeRecords(stored, this.now())
    if (!recordsEqual(stored, records)) {
      this.config.set('browserKnownSites', records)
    }
    return records
  }

  /** Recently visited hostnames, newest first, without any session evidence. */
  recentSites(): BrowserRecentSitesState {
    return {
      sites: this.readRecords()
        .slice(0, MAX_RECENT_SITES)
        .map(({ hostname, lastVisitedAt, insecure, port }) => ({
          hostname,
          lastVisitedAt,
          ...(insecure ? { insecure } : {}),
          ...(port ? { port } : {}),
        })),
    }
  }

  list(cookieSignals: BrowserCookieSignal[]): BrowserKnownSessionsState {
    const records = this.readRecords()

    const sessions: BrowserKnownSession[] = []
    for (const record of records) {
      let evidence: BrowserSessionEvidence | null = null
      let lastObservedAt = record.lastVisitedAt
      if (record.signInCompletedAt) {
        evidence = 'sign-in-completed'
        lastObservedAt = record.signInCompletedAt
      } else if (
        cookieSignals.some((cookie) => cookieMatchesHost(cookie.domain, record.hostname))
      ) {
        evidence = 'cookies'
      }
      if (evidence) {
        sessions.push({ hostname: record.hostname, evidence, lastObservedAt })
      }
    }

    sessions.sort((a, b) => {
      if (a.evidence !== b.evidence) return a.evidence === 'sign-in-completed' ? -1 : 1
      return Date.parse(b.lastObservedAt) - Date.parse(a.lastObservedAt)
    })
    return { sessions: sessions.slice(0, MAX_EXPOSED_SESSIONS) }
  }
}
