/**
 * Upgrade-reason registry.
 *
 * Single source of truth for the language shown when a user is routed to the
 * upgrade page after hitting a usage limit, and for where that route points.
 * The same copy drives both the upgrade-page header and the threshold/limit
 * emails, so the in-app and email journeys never drift apart.
 */
import { SITE_URL } from '@/lib/core/utils/urls'

/** The limit categories that can route a user to the upgrade page. */
const UPGRADE_REASONS = ['credits', 'storage', 'tables', 'seats'] as const

export type UpgradeReason = (typeof UPGRADE_REASONS)[number]

/** URL query key the upgrade page reads to resolve the reason. */
export const UPGRADE_REASON_PARAM = 'reason' as const

/** Header shown on the upgrade page when no (or an invalid) reason is present. */
export const DEFAULT_UPGRADE_HEADER = 'Plans that scale with you' as const

interface UpgradeReasonCopy {
  /** Upgrade-page `<h1>` header. */
  header: string
  /** Lowercase noun for the limited resource (e.g. "tables", "storage"). */
  noun: string
  /** Subject line for the 80% warning email. */
  warningSubject: string
  /** Subject line for the 100% limit-reached email. */
  reachedSubject: string
  /** One-line body lead for the warning email (running low). */
  warningLead: string
  /** One-line body lead for the limit-reached email. */
  reachedLead: string
}

/**
 * Per-reason copy. Headers follow the "Upgrade to scale ..." pattern; email
 * subjects/leads reuse the same noun so a user sees consistent language whether
 * they arrive from the app or from an email.
 */
export const UPGRADE_REASON_COPY: Record<UpgradeReason, UpgradeReasonCopy> = {
  credits: {
    header: 'Upgrade to scale your usage',
    noun: 'credits',
    warningSubject: "You're nearing your usage limit",
    reachedSubject: "You've reached your usage limit",
    warningLead: "You're approaching your usage limit.",
    reachedLead: "You've reached your usage limit.",
  },
  storage: {
    header: 'Upgrade to scale your storage',
    noun: 'storage',
    warningSubject: "You're running low on storage",
    reachedSubject: "You've reached your storage limit",
    warningLead: "You're running low on storage.",
    reachedLead: "You've reached your storage limit.",
  },
  tables: {
    header: 'Upgrade to scale your tables',
    noun: 'table rows',
    warningSubject: "You're running low on table space",
    reachedSubject: "You've reached your table limit",
    warningLead: "You're running low on table space.",
    reachedLead: "You've reached your table limit.",
  },
  seats: {
    header: 'Upgrade to scale with your teammates',
    noun: 'seats',
    warningSubject: "You're running low on seats",
    reachedSubject: "You've used all your seats",
    warningLead: "You're running low on seats for your team.",
    reachedLead: "You've used all the seats on your plan.",
  },
}

/** Type guard for a raw query value against the known reasons. */
export function isUpgradeReason(value: string | null | undefined): value is UpgradeReason {
  return value != null && (UPGRADE_REASONS as readonly string[]).includes(value)
}

/** The upgrade reason a page's search params carry, if it is a known one. */
export function parseUpgradeReason(
  query: Record<string, string | string[] | undefined>
): UpgradeReason | undefined {
  const raw = query[UPGRADE_REASON_PARAM]
  const value = Array.isArray(raw) ? raw[0] : raw
  return isUpgradeReason(value) ? value : undefined
}

/**
 * Build a link to the plans of the viewer's organization, through the account-scoped `/upgrade`
 * entry, optionally tagged with the reason that sent the user there so the page can swap its
 * header. Every workspace the viewer opens renders in that organization.
 */
export function buildUpgradeHref(reason?: UpgradeReason): string {
  return reason ? `/upgrade?${UPGRADE_REASON_PARAM}=${reason}` : '/upgrade'
}

/**
 * Absolute upgrade URL on the hosted app.
 *
 * Self-hosted deployments talk to Chat through a Chat key issued by the user's
 * sim.ai account, so their plan and credits live there rather than on the local
 * instance. A local workspace id is meaningless on the hosted app, so this
 * points at the account-scoped `/upgrade` entry, which resolves the signed-in
 * user's own workspace.
 */
export function buildHostedUpgradeUrl(reason?: UpgradeReason): string {
  const base = `${SITE_URL}/upgrade`
  return reason ? `${base}?${UPGRADE_REASON_PARAM}=${reason}` : base
}

/**
 * Billing on the hosted app, for raising a usage limit. A self-hosted deployment cannot know the
 * viewer's hosted organization, so this is the hosted entry that redirects the signed-in viewer
 * to their organization's Subscription settings.
 */
export const HOSTED_BILLING_SETTINGS_URL = `${SITE_URL}/account/settings/billing` as const
